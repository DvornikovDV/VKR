import { Types } from 'mongoose';
import { EdgeConfiguration, IEdgeConfiguration } from '../models/EdgeConfiguration';
import { EdgeConfigurationLifecycleState } from '../types';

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

        const pending = await EdgeConfiguration.findOne({
            edgeId,
            lifecycleState: { $in: ['validating', 'stored', 'staging', 'staged_for_restart'] }
        });
        if (pending) {
            throw new EdgeConfigurationConflictError('Concurrent operation already in progress for this edge');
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
                    lifecycleState: 'validating',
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

    async updateOperationState(
        operationId: string | Types.ObjectId,
        expectedStates: EdgeConfigurationLifecycleState[],
        newState: EdgeConfigurationLifecycleState,
        errorMetadata?: string
    ): Promise<IEdgeConfiguration> {
        const updateDoc: any = { lifecycleState: newState };
        if (errorMetadata !== undefined) {
            updateDoc.errorMetadata = errorMetadata;
        }

        const config = await EdgeConfiguration.findOneAndUpdate(
            { _id: operationId, lifecycleState: { $in: expectedStates } },
            { $set: updateDoc },
            { new: true }
        );

        if (!config) {
            const existing = await EdgeConfiguration.findById(operationId);
            if (!existing) {
                throw new EdgeConfigurationNotFoundError('Operation not found');
            }
            throw new EdgeConfigurationConflictError(`Operation is in state ${existing.lifecycleState}, expected one of ${expectedStates.join(', ')}`);
        }

        return config;
    }

    async getOperation(operationId: string | Types.ObjectId): Promise<IEdgeConfiguration> {
        const config = await EdgeConfiguration.findById(operationId);
        if (!config) {
            throw new EdgeConfigurationNotFoundError('Operation not found');
        }
        return config;
    }

    async getPendingOperations(edgeId: string | Types.ObjectId): Promise<IEdgeConfiguration[]> {
        return EdgeConfiguration.find({
            edgeId,
            lifecycleState: { $in: ['validating', 'stored', 'staging', 'staged_for_restart'] }
        }).sort({ revision: 1 });
    }
    
    async getAcceptedConfiguration(edgeId: string | Types.ObjectId): Promise<IEdgeConfiguration | null> {
        return EdgeConfiguration.findOne({
            edgeId,
            lifecycleState: { $in: ['stored', 'staging', 'staged_for_restart', 'applied'] }
        }).sort({ revision: -1 });
    }

    async markRevisionApplied(edgeId: string | Types.ObjectId, revision: number): Promise<void> {
        const latest = await EdgeConfiguration.findOne({ edgeId }).sort({ revision: -1 });
        if (!latest) return;
        
        if (latest.revision === revision) {
            if (['stored', 'staging', 'staged_for_restart'].includes(latest.lifecycleState)) {
                latest.lifecycleState = 'applied';
                await latest.save();
            }
        }
    }
}

export const edgeConfigurationsService = new EdgeConfigurationsService();
