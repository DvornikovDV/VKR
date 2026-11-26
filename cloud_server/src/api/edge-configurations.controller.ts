import crypto from 'crypto';
import { type NextFunction, type Response } from 'express';
import mongoose from 'mongoose';
import { ENV } from '../config/env';
import { EdgeServer } from '../models/EdgeServer';
import {
    EdgeConfigurationConflictError,
    EdgeConfigurationNotFoundError,
    edgeConfigurationsService,
} from '../services/edge-configurations.service';
import { generateEdgeSessionToken } from '../services/edge-lifecycle.domain';
import { applyEdgeConfigToSupervisor } from '../services/supervisor-client.service';
import { type AuthRequest } from './middlewares/auth.middleware';
import { AppError } from './middlewares/error.middleware';

interface EdgeConfigurationOperationData {
    operationId: string;
    edgeId: string;
    revision: number;
    status: string;
    errorMetadata: Record<string, unknown> | null;
}

interface EdgeConfigurationSuccessResponse {
    status: 'success';
    data: EdgeConfigurationOperationData;
}

interface EdgeActiveConfigurationSuccessResponse {
    status: 'success';
    data: {
        payload: string;
        revision: number;
    };
}

function requireUser(req: AuthRequest): { userId: string } {
    if (!req.user) {
        throw new AppError('Authentication required', 401, true, 'unauthorized');
    }
    return { userId: req.user.userId };
}

function requireValidObjectId(value: string | undefined, label: string): string {
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (!normalized || !mongoose.isValidObjectId(normalized)) {
        throw new AppError(`Invalid ${label}`, 400, true, 'bad_request');
    }
    return normalized;
}

function extractYamlPayload(body: unknown): string {
    if (typeof body === 'string') {
        return body;
    }
    if (Buffer.isBuffer(body)) {
        return body.toString('utf8');
    }
    throw new AppError('Payload must be a plain YAML string', 400, true, 'invalid_config_payload');
}

function mapSupervisorError(status: number, message: string, unreachable?: boolean): AppError {
    if (unreachable || status === 503) {
        return new AppError(message, 503, true, 'supervisor_unavailable');
    }
    if (status === 400) {
        return new AppError(message, 400, true, 'config_validation_failed');
    }
    if (status >= 500) {
        return new AppError(message, status, true, 'supervisor_error');
    }
    return new AppError(message, status, true, 'config_apply_rejected');
}

export class EdgeConfigurationsController {
    static async submitConfiguration(
        req: AuthRequest,
        res: Response,
        next: NextFunction,
    ): Promise<void> {
        try {
            const { userId: requestedBy } = requireUser(req);
            const edgeId = requireValidObjectId(req.params.edgeId, 'edgeId');
            const yamlPayload = extractYamlPayload(req.body);

            const idempotencyKey = req.header('Idempotency-Key')?.trim();
            if (!idempotencyKey) {
                throw new AppError(
                    'Idempotency-Key header is required',
                    400,
                    true,
                    'missing_idempotency_key',
                );
            }

            const edgeServer = await EdgeServer.findById(edgeId)
                .select('pollingEnabled persistentCredential.version')
                .lean<{
                    pollingEnabled?: boolean;
                    persistentCredential?: { version?: number } | null;
                } | null>()
                .exec();

            if (!edgeServer) {
                throw new AppError('Edge server not found', 404, true, 'edge_not_found');
            }

            const payloadFingerprint = crypto.createHash('sha256').update(yamlPayload).digest('hex');
            const pollingEnabled = edgeServer.pollingEnabled !== false;
            const tokenTtl = ENV.EDGE_SESSION_TOKEN_TTL ?? '15m';

            // Validate and apply via Edge Supervisor before persisting to MongoDB.
            const supervisorResult = await applyEdgeConfigToSupervisor({
                edgeId,
                yamlPayload,
                sessionToken: generateEdgeSessionToken(
                    edgeId,
                    tokenTtl,
                    edgeServer.persistentCredential?.version,
                ),
                pollingEnabled,
            });

            if (!supervisorResult.ok) {
                throw mapSupervisorError(
                    supervisorResult.status,
                    supervisorResult.error,
                    supervisorResult.unreachable,
                );
            }

            const config = await edgeConfigurationsService.allocateOperation(
                edgeId,
                requestedBy,
                idempotencyKey,
                yamlPayload,
                payloadFingerprint,
            );

            const payload: EdgeConfigurationSuccessResponse = {
                status: 'success',
                data: {
                    operationId: config._id.toString(),
                    edgeId: config.edgeId.toString(),
                    revision: config.revision,
                    status: config.lifecycleState,
                    errorMetadata: config.errorMetadata ?? null,
                },
            };
            res.status(200).json(payload);
        } catch (error: unknown) {
            if (
                error instanceof EdgeConfigurationConflictError ||
                (error instanceof Error && error.name === 'EdgeConfigurationConflictError')
            ) {
                next(new AppError(error.message, 409, true, 'idempotency_conflict'));
                return;
            }
            next(error);
        }
    }

    static async getOperationStatus(
        req: AuthRequest,
        res: Response,
        next: NextFunction,
    ): Promise<void> {
        try {
            requireUser(req);
            const edgeId = requireValidObjectId(req.params.edgeId, 'edgeId');
            const operationId = requireValidObjectId(req.params.operationId, 'operationId');

            const config = await edgeConfigurationsService.getOperation(operationId);
            if (config.edgeId.toString() !== edgeId) {
                throw new AppError('Operation not found for this edge', 404, true, 'operation_not_found');
            }

            const payload: EdgeConfigurationSuccessResponse = {
                status: 'success',
                data: {
                    operationId: config._id.toString(),
                    edgeId: config.edgeId.toString(),
                    revision: config.revision,
                    status: config.lifecycleState,
                    errorMetadata: config.errorMetadata ?? null,
                },
            };
            res.status(200).json(payload);
        } catch (error: unknown) {
            if (
                error instanceof EdgeConfigurationNotFoundError ||
                (error instanceof Error && error.name === 'EdgeConfigurationNotFoundError')
            ) {
                next(new AppError(error.message, 404, true, 'operation_not_found'));
                return;
            }
            next(error);
        }
    }

    static async getActiveConfiguration(
        req: AuthRequest,
        res: Response,
        next: NextFunction,
    ): Promise<void> {
        try {
            requireUser(req);
            const edgeId = requireValidObjectId(req.params.edgeId, 'edgeId');

            const edgeExists = await EdgeServer.exists({ _id: edgeId });
            if (!edgeExists) {
                throw new AppError('Edge server not found', 404, true, 'edge_not_found');
            }

            const config = await edgeConfigurationsService.getAcceptedConfiguration(edgeId);
            if (!config) {
                throw new AppError(
                    'Active configuration not found',
                    404,
                    true,
                    'active_config_not_found',
                );
            }

            const payload: EdgeActiveConfigurationSuccessResponse = {
                status: 'success',
                data: {
                    payload: config.payload,
                    revision: config.revision,
                },
            };
            res.status(200).json(payload);
        } catch (error: unknown) {
            next(error);
        }
    }
}
