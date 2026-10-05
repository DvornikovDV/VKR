import { type Response } from 'express';
import { type AuthRequest } from './middlewares/auth.middleware';
import { edgeConfigurationsService } from '../services/edge-configurations.service';
import { ENV } from '../config/env';
import crypto from 'crypto';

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

            // Send configuration to Edge Supervisor via HTTP
            let supervisorResponse: globalThis.Response;
            try {
                const controllerUrl = `${ENV.SUPERVISOR_INTERNAL_URL}/api/internal/supervisor/apply/${edgeId}`;
                supervisorResponse = await fetch(controllerUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-yaml',
                        'X-Session-Token': ENV.INFRA_TOKEN || '',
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

            // Since it's synchronous and already validated by the supervisor, mark as applied or stored
            // depending on existing lifecycle logic, we can transition it directly.
            // EdgeConfigurationsService allows 'stored', 'staging', 'staged_for_restart', 'applied'
            if (config.lifecycleState === 'validating') {
                await edgeConfigurationsService.updateOperationState(config._id, ['validating'], 'stored');
                config.lifecycleState = 'stored';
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
}
