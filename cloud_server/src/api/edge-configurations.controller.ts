import { type Response } from 'express';
import { type AuthRequest } from './middlewares/auth.middleware';
import { edgeConfigurationsService } from '../services/edge-configurations.service';
import { ENV } from '../config/env';
import crypto from 'crypto';
import { generateEdgeSessionToken } from '../services/edge-lifecycle.domain';
import { EdgeServer } from '../models/EdgeServer';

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

            // Fetch EdgeServer to get pollingEnabled state
            const edgeServer = await EdgeServer.findById(edgeId).select('pollingEnabled').lean().exec();
            const pollingEnabled = edgeServer?.pollingEnabled !== false;

            // Send configuration to Edge Supervisor via HTTP
            let supervisorResponse: globalThis.Response;
            try {
                const controllerUrl = `${ENV.SUPERVISOR_INTERNAL_URL}/api/internal/supervisor/apply/${edgeId}`;
                supervisorResponse = await fetch(controllerUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-yaml',
                        'Authorization': `Bearer ${ENV.INFRA_TOKEN || ''}`,
                        'X-Session-Token': generateEdgeSessionToken(edgeId, '30d'),
                        'X-Polling-Enabled': pollingEnabled ? 'true' : 'false',
                    },
                    body: yamlPayload,
                });
            } catch (fetchErr) {
                console.error(`[edge-config] Failed to reach Supervisor for edge ${edgeId}:`, fetchErr);
                res.status(503).json({ error: 'Edge Supervisor is unreachable' });
                return;
            }

            if (!supervisorResponse.ok) {
                const bodyText = await supervisorResponse.text();
                let errorDetails = 'Supervisor validation failed';
                
                if (bodyText && bodyText.trim() !== '') {
                    errorDetails = bodyText.trim();
                    try {
                        const errorJson = JSON.parse(bodyText);
                        if (errorJson && typeof errorJson === 'object' && 'error' in errorJson) {
                            errorDetails = String(errorJson.error);
                        }
                    } catch {
                        // Fallback to plain text which is already set
                    }
                }
                
                // console.error(`[edge-config] Validation failed for edge ${edgeId}:`, errorDetails);
                
                res.status(supervisorResponse.status).json({ error: errorDetails });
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
