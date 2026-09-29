import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { edgeConfigurationsService } from '../../src/services/edge-configurations.service';
import { EdgeConfiguration } from '../../src/models/EdgeConfiguration';

vi.mock('../../src/models/EdgeConfiguration', () => {
    const EdgeConfiguration = function(this: any, data: any) {
        Object.assign(this, data);
    };
    EdgeConfiguration.prototype.save = vi.fn();
    EdgeConfiguration.findOne = vi.fn();
    EdgeConfiguration.findById = vi.fn();
    EdgeConfiguration.findOneAndUpdate = vi.fn();
    return { EdgeConfiguration };
});

describe('Edge Configurations Service', () => {
    const edgeId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId();

    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('allocates a new revision for the first submission', async () => {
        vi.mocked(EdgeConfiguration.findOne)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null)
            .mockReturnValueOnce({
                sort: vi.fn().mockReturnValue({
                    select: vi.fn().mockResolvedValue(null)
                })
            } as any);
        
        const mockConfig = {
            revision: 1,
            lifecycleState: 'validating',
        };
        vi.mocked(EdgeConfiguration.prototype.save).mockResolvedValueOnce(mockConfig as any);

        const config = await edgeConfigurationsService.allocateOperation(
            edgeId,
            userId,
            'idempotency1',
            'payload1',
            'fingerprint1'
        );
        expect(config.revision).toBe(1);
        expect(config.lifecycleState).toBe('validating');
        expect(EdgeConfiguration.prototype.save).toHaveBeenCalled();
    });

    it('rejects changed payload conflict for the same idempotency key', async () => {
        const mockConfig = {
            idempotencyKey: 'idempotency2',
            payloadFingerprint: 'different_hash',
            edgeId: edgeId,
        };
        vi.mocked(EdgeConfiguration.findOne).mockResolvedValueOnce(mockConfig as any);

        await expect(
            edgeConfigurationsService.allocateOperation(
                edgeId,
                userId,
                'idempotency2',
                'payload2',
                'fingerprint2'
            )
        ).rejects.toThrow(/Idempotency key reused with a different payload/);
    });

    it('rejects concurrent updates for the same edge with different idempotency key', async () => {
        // First findOne (idempotency key check) returns null
        vi.mocked(EdgeConfiguration.findOne).mockResolvedValueOnce(null);
        
        // Second findOne (pending operations check) returns an active operation
        const pendingConfig = {
            _id: new mongoose.Types.ObjectId(),
            edgeId: edgeId,
            lifecycleState: 'validating'
        };
        vi.mocked(EdgeConfiguration.findOne).mockResolvedValueOnce(pendingConfig as any);

        await expect(
            edgeConfigurationsService.allocateOperation(
                edgeId,
                userId,
                'idempotency_concurrent',
                'payload_concurrent',
                'fingerprint_concurrent'
            )
        ).rejects.toThrow(/Concurrent operation already in progress for this edge/);
    });

    it('returns the existing operation for idempotent replay', async () => {
        const mockConfig = {
            _id: new mongoose.Types.ObjectId(),
            revision: 3,
            idempotencyKey: 'idempotency3',
            payloadFingerprint: 'fingerprint3',
            edgeId: edgeId,
        };
        vi.mocked(EdgeConfiguration.findOne).mockResolvedValueOnce(mockConfig as any);

        const config = await edgeConfigurationsService.allocateOperation(
            edgeId,
            userId,
            'idempotency3',
            'payload3',
            'fingerprint3'
        );
        
        expect(config._id).toBe(mockConfig._id);
        expect(config.revision).toBe(3);
    });

    it('rejects update operation state for stale acknowledgment', async () => {
        vi.mocked(EdgeConfiguration.findOneAndUpdate).mockResolvedValueOnce(null);
        vi.mocked(EdgeConfiguration.findById).mockResolvedValueOnce({
            lifecycleState: 'stored'
        } as any);

        await expect(
            edgeConfigurationsService.updateOperationState(
                new mongoose.Types.ObjectId().toString(),
                ['validating'],
                'validation_failed'
            )
        ).rejects.toThrow(/Operation is in state stored/);
    });

    it('allows recovering operation state after database reconstruction', async () => {
        const mockConfig = {
            _id: new mongoose.Types.ObjectId(),
            status: 'validating',
        };
        vi.mocked(EdgeConfiguration.findOne).mockReturnValueOnce({
            sort: vi.fn().mockResolvedValue({
                _id: mockConfig._id,
                lifecycleState: 'validating',
                revision: 1,
                errorMetadata: null,
            })
        } as any);

        const operation = await edgeConfigurationsService.getAcceptedConfiguration(
            edgeId
        );

        expect(operation).not.toBeNull();
        expect(operation!.lifecycleState).toBe('validating');
    });

    it('advances cloud state to applied only for matching latest revision', async () => {
        const mockConfig = {
            _id: new mongoose.Types.ObjectId(),
            revision: 5,
            lifecycleState: 'staged_for_restart',
            save: vi.fn().mockResolvedValue(true)
        };
        vi.mocked(EdgeConfiguration.findOne).mockReturnValue({
            sort: vi.fn().mockResolvedValue(mockConfig)
        } as any);

        await edgeConfigurationsService.markRevisionApplied(edgeId, 5);

        expect(mockConfig.lifecycleState).toBe('applied');
        expect(mockConfig.save).toHaveBeenCalled();
    });
});
