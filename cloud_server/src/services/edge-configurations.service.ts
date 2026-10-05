import { Types } from 'mongoose';
import { EdgeConfiguration, IEdgeConfiguration } from '../models/EdgeConfiguration';

export class EdgeConfigurationConflictError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'EdgeConfigurationConflictError';
    }
}

export class EdgeConfigurationNotFoundError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'EdgeConfigurationNotFoundError';
    }
}

export class EdgeConfigurationsService {
    async allocateOperation(
        edgeId: string | Types.ObjectId,
        requestedBy: string | Types.ObjectId,
        idempotencyKey: string,
        payload: string,
        payloadFingerprint: string
    ): Promise<IEdgeConfiguration> {
        const existing = await EdgeConfiguration.findOne({ idempotencyKey });
        if (existing) {
            if (existing.edgeId.toString() !== edgeId.toString()) {
                throw new EdgeConfigurationConflictError('Idempotency key reused for a different edge');
            }
            if (existing.payloadFingerprint !== payloadFingerprint) {
                throw new EdgeConfigurationConflictError('Idempotency key reused with a different payload');
            }
            return existing;
        }

        const maxConfig = await EdgeConfiguration.findOne({ edgeId }).sort({ revision: -1 }).select('revision');
        let nextRevision = maxConfig ? maxConfig.revision + 1 : 1;

        let attempt = 0;
        while (attempt < 5) {
            try {
                const config = new EdgeConfiguration({
                    edgeId,
                    revision: nextRevision,
                    payloadFingerprint,
                    payload,
                    requestedBy,
                    idempotencyKey,
                    lifecycleState: 'applied',
                });
                await config.save();
                return config;
            } catch (e: any) {
                if (e.code === 11000 && e.keyPattern && e.keyPattern.revision === 1) {
                    nextRevision++;
                    attempt++;
                } else if (e.code === 11000 && e.keyPattern && e.keyPattern.idempotencyKey === 1) {
                    const concurrent = await EdgeConfiguration.findOne({ idempotencyKey });
                    if (concurrent) {
                        if (concurrent.edgeId.toString() !== edgeId.toString() || concurrent.payloadFingerprint !== payloadFingerprint) {
                            throw new EdgeConfigurationConflictError('Idempotency key reused with a different payload concurrently');
                        }
                        return concurrent;
                    }
                    throw e;
                } else {
                    throw e;
                }
            }
        }
        throw new Error('Failed to allocate configuration revision after multiple attempts');
    }

    async getOperation(operationId: string | Types.ObjectId): Promise<IEdgeConfiguration> {
        const config = await EdgeConfiguration.findById(operationId);
        if (!config) {
            throw new EdgeConfigurationNotFoundError('Operation not found');
        }
        return config;
    }

    async getAcceptedConfiguration(edgeId: string | Types.ObjectId): Promise<IEdgeConfiguration | null> {
        return EdgeConfiguration.findOne({ edgeId, lifecycleState: 'applied' }).sort({ revision: -1 });
    }
}

export const edgeConfigurationsService = new EdgeConfigurationsService();
