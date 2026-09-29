import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { type Socket } from 'socket.io';
import { registerEdgeConfigurationHandlers } from '../../../../src/socket/events/edge-configuration';
import { edgeConfigurationsService } from '../../../../src/services/edge-configurations.service';
import { attachAuthenticatedEdgeContext, markTrustedSessionLost } from '../../../../src/socket/events/edge-runtime-session';

describe('Edge Configuration Socket Handlers', () => {
    let mockSocket: any;
    const edgeId = new mongoose.Types.ObjectId().toString();
    const operationId = new mongoose.Types.ObjectId().toString();

    beforeEach(() => {
        mockSocket = {
            id: 'socket-1',
            data: {},
            emit: vi.fn(),
            on: vi.fn(),
            connected: true,
        };
        attachAuthenticatedEdgeContext(mockSocket as Socket, {
            edgeId,
            lifecycleState: 'Active',
            credentialVersion: 1,
        });
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('Security', () => {
        it('ignores messages from untrusted sockets', async () => {
            markTrustedSessionLost(mockSocket as Socket);
            registerEdgeConfigurationHandlers(mockSocket as Socket, edgeId);

            const validateHandler = mockSocket.on.mock.calls.find((c: any) => c[0] === 'config_validate_result')![1];
            const updateSpy = vi.spyOn(edgeConfigurationsService, 'updateOperationState');
            
            await validateHandler({
                operationId,
                success: true,
            });

            expect(updateSpy).not.toHaveBeenCalled();
        });

        it('ignores messages from mismatched edgeId', async () => {
            registerEdgeConfigurationHandlers(mockSocket as Socket, new mongoose.Types.ObjectId().toString());

            const validateHandler = mockSocket.on.mock.calls.find((c: any) => c[0] === 'config_validate_result')![1];
            const updateSpy = vi.spyOn(edgeConfigurationsService, 'updateOperationState');
            
            await validateHandler({
                operationId,
                success: true,
            });

            expect(updateSpy).not.toHaveBeenCalled();
        });
    });

    describe('config_validate_result', () => {
        it('handles validation failure correctly and sets safe error metadata', async () => {
            registerEdgeConfigurationHandlers(mockSocket as Socket, edgeId);
            const validateHandler = mockSocket.on.mock.calls.find((c: any) => c[0] === 'config_validate_result')![1];

            const updateSpy = vi.spyOn(edgeConfigurationsService, 'updateOperationState').mockResolvedValue({} as any);

            await validateHandler({
                operationId,
                edgeId,
                revision: '1',
                success: false,
                error: 'Validation failed',
            });

            expect(updateSpy).toHaveBeenCalledWith(
                operationId,
                ['validating'],
                'validation_failed',
                'Validation failed'
            );
            expect(mockSocket.emit).not.toHaveBeenCalled();
        });

        it('progresses to staging on successful validation', async () => {
            registerEdgeConfigurationHandlers(mockSocket as Socket, edgeId);
            const validateHandler = mockSocket.on.mock.calls.find((c: any) => c[0] === 'config_validate_result')![1];

            const mockConfig = {
                _id: new mongoose.Types.ObjectId(operationId),
                edgeId: new mongoose.Types.ObjectId(edgeId),
                revision: 1,
                payload: 'yaml_content',
            };

            const updateSpy = vi.spyOn(edgeConfigurationsService, 'updateOperationState').mockResolvedValue(mockConfig as any);

            await validateHandler({
                operationId,
                edgeId,
                revision: '1',
                success: true,
            });

            expect(updateSpy).toHaveBeenCalledWith(
                operationId,
                ['validating'],
                'stored',
                undefined
            );
            expect(mockSocket.emit).toHaveBeenCalledWith('config_stage_request', {
                operationId: mockConfig._id.toString(),
                edgeId: mockConfig.edgeId.toString(),
                revision: '1',
                payload: 'yaml_content',
            });
        });
    });

    describe('config_stage_result', () => {
        it('handles delivery failure correctly and writes metadata', async () => {
            registerEdgeConfigurationHandlers(mockSocket as Socket, edgeId);
            const stageHandler = mockSocket.on.mock.calls.find((c: any) => c[0] === 'config_stage_result')![1];

            const updateSpy = vi.spyOn(edgeConfigurationsService, 'updateOperationState').mockResolvedValue({} as any);

            await stageHandler({
                operationId,
                edgeId,
                revision: '1',
                success: false,
                error: 'Failed to write file',
            });

            expect(updateSpy).toHaveBeenCalledWith(
                operationId,
                ['stored', 'staging', 'staged_for_restart'],
                'delivery_failed',
                'Failed to write file'
            );
        });

        it('progresses to staged_for_restart on success', async () => {
            registerEdgeConfigurationHandlers(mockSocket as Socket, edgeId);
            const stageHandler = mockSocket.on.mock.calls.find((c: any) => c[0] === 'config_stage_result')![1];

            const updateSpy = vi.spyOn(edgeConfigurationsService, 'updateOperationState').mockResolvedValue({} as any);

            await stageHandler({
                operationId,
                edgeId,
                revision: '1',
                success: true,
            });

            expect(updateSpy).toHaveBeenCalledWith(
                operationId,
                ['stored', 'staging', 'staged_for_restart'],
                'staged_for_restart',
                undefined
            );
        });
    });
});
