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
            .mockReturnValueOnce({
                sort: vi.fn().mockReturnValue({
                    select: vi.fn().mockResolvedValue(null)
                })
            } as any);
        
        vi.mocked(EdgeConfiguration.prototype.save).mockResolvedValueOnce({} as any);

        const config = await edgeConfigurationsService.allocateOperation(
            edgeId,
            userId,
            'idempotency1',
            'payload1',
            'fingerprint1'
        );
        expect(config.revision).toBe(1);
        expect(config.lifecycleState).toBe('applied');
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

    it('returns the latest applied configuration', async () => {
        vi.mocked(EdgeConfiguration.findOne).mockReturnValueOnce({
            sort: vi.fn().mockResolvedValue({
                _id: new mongoose.Types.ObjectId(),
                lifecycleState: 'applied',
                revision: 1,
            })
        } as any);

        const operation = await edgeConfigurationsService.getAcceptedConfiguration(edgeId);

        expect(operation).not.toBeNull();
        expect(operation!.lifecycleState).toBe('applied');
    });
});
