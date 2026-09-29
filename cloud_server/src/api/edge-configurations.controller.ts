import { type Response } from 'express';
import { type AuthRequest } from './middlewares/auth.middleware';
import { edgeConfigurationsService } from '../services/edge-configurations.service';
import { getActiveTrustedEdgeSocket } from '../socket/events/edge';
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

            const socket = getActiveTrustedEdgeSocket(edgeId);
            if (!socket) {
                res.status(503).json({ error: 'Edge server is not connected' });
                return;
            }

            const config = await edgeConfigurationsService.allocateOperation(
                edgeId,
                requestedBy,
                idempotencyKey,
                yamlPayload,
                payloadFingerprint
            );

            if (config.lifecycleState !== 'validating') {
                res.status(202).json({
                    operationId: config._id.toString(),
                    edgeId: config.edgeId.toString(),
                    revision: config.revision,
                    status: config.lifecycleState,
                    errorMetadata: config.errorMetadata,
                });
                return;
            }

            socket.emit('config_validate_request', {
                operationId: config._id.toString(),
                edgeId,
                revision: config.revision.toString(),
                payload: yamlPayload,
            });

            // Wait bounded interval
            let attempts = 0;
            let currentState: string = config.lifecycleState;
            let latestConfig = config;

            while (attempts < 50 && currentState === 'validating') {
                await new Promise((resolve) => setTimeout(resolve, 100));
                latestConfig = await edgeConfigurationsService.getOperation(config._id);
                currentState = latestConfig.lifecycleState;
                attempts++;
            }

            if (currentState === 'validating') {
                res.status(202).json({
                    operationId: latestConfig._id.toString(),
                    edgeId: latestConfig.edgeId.toString(),
                    revision: latestConfig.revision,
                    status: latestConfig.lifecycleState,
                });
                return;
            }

            const isTerminalError = currentState === 'validation_failed' || currentState === 'delivery_failed';
            res.status(isTerminalError ? 400 : 200).json({
                operationId: latestConfig._id.toString(),
                edgeId: latestConfig.edgeId.toString(),
                revision: latestConfig.revision,
                status: latestConfig.lifecycleState,
                errorMetadata: latestConfig.errorMetadata,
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
