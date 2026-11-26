import { type Response } from 'express';
import { type AuthRequest } from './middlewares/auth.middleware';
import { ENV } from '../config/env';
import { edgeConfigurationsService } from '../services/edge-configurations.service';
import crypto from 'crypto';
import { generateEdgeSessionToken } from '../services/edge-lifecycle.domain';
import { EdgeServer } from '../models/EdgeServer';
import { applyEdgeConfigToSupervisor } from '../services/supervisor-client.service';

export class EdgeConfigurationsController {
    static async submitConfiguration(req: AuthRequest, res: Response): Promise<void> {
        try {
            const edgeId = req.params.edgeId;
            let yamlPayload: string;
            if (typeof req.body === 'string') {
                yamlPayload = req.body;
            } else if (Buffer.isBuffer(req.body)) {
                yamlPayload = req.body.toString('utf8');
            } else {
                res.status(400).json({ error: 'Payload must be a plain YAML string' });
                return;
            }

            const idempotencyKey = req.header('Idempotency-Key');
            if (!idempotencyKey) {
                res.status(400).json({ error: 'Idempotency-Key header is required' });
                return;
            }

            const requestedBy = req.user!.userId;
            const payloadFingerprint = crypto.createHash('sha256').update(yamlPayload).digest('hex');

            // Fetch EdgeServer to get pollingEnabled state and current credential version
            const edgeServer = await EdgeServer.findById(edgeId)
                .select('pollingEnabled persistentCredential.version')
                .lean<{
                    pollingEnabled?: boolean;
                    persistentCredential?: { version?: number } | null;
                } | null>()
                .exec();
            const pollingEnabled = edgeServer?.pollingEnabled !== false;
            const tokenTtl = ENV.EDGE_SESSION_TOKEN_TTL ?? '15m';

            // Send configuration to Edge Supervisor via shared HTTP client
            const supervisorResult = await applyEdgeConfigToSupervisor({
                edgeId,
                yamlPayload,
                sessionToken: generateEdgeSessionToken(
                    edgeId,
                    tokenTtl,
                    edgeServer?.persistentCredential?.version,
                ),
                pollingEnabled,
            });

            if (!supervisorResult.ok) {
                res.status(supervisorResult.status).json({ error: supervisorResult.error });
                return;
            }

            // Supervisor validated it and returned 200 OK, save to DB
            const config = await edgeConfigurationsService.allocateOperation(
                edgeId,
                requestedBy,
                idempotencyKey,
                yamlPayload,
                payloadFingerprint
            );

            res.status(200).json({
                operationId: config._id.toString(),
                edgeId: config.edgeId.toString(),
                revision: config.revision,
                status: config.lifecycleState,
                errorMetadata: config.errorMetadata,
            });
            return;
        } catch (error: any) {
            if (error.name === 'EdgeConfigurationConflictError') {
                res.status(409).json({ error: error.message });
                return;
            }
            console.error('[edge-config] Submit error:', error);
            res.status(500).json({ error: 'Internal server error' });
            return;
        }
    }

    static async getOperationStatus(req: AuthRequest, res: Response): Promise<void> {
        try {
            const { edgeId, operationId } = req.params;
            const config = await edgeConfigurationsService.getOperation(operationId);

            if (config.edgeId.toString() !== edgeId) {
                res.status(404).json({ error: 'Operation not found for this edge' });
                return;
            }

            res.status(200).json({
                operationId: config._id.toString(),
                edgeId: config.edgeId.toString(),
                revision: config.revision,
                status: config.lifecycleState,
                errorMetadata: config.errorMetadata,
            });
            return;
        } catch (error: any) {
            if (error.name === 'EdgeConfigurationNotFoundError') {
                res.status(404).json({ error: error.message });
                return;
            }
            console.error('[edge-config] Get status error:', error);
            res.status(500).json({ error: 'Internal server error' });
            return;
        }
    }

    static async getActiveConfiguration(req: AuthRequest, res: Response): Promise<void> {
        try {
            const { edgeId } = req.params;
            const config = await edgeConfigurationsService.getAcceptedConfiguration(edgeId);

            if (!config) {
                res.status(404).json({ error: 'Active configuration not found' });
                return;
            }

            res.status(200).json({
                payload: config.payload,
                revision: config.revision,
            });
            return;
        } catch (error: any) {
            console.error('[edge-config] Get active configuration error:', error);
            res.status(500).json({ error: 'Internal server error' });
            return;
        }
    }
}
