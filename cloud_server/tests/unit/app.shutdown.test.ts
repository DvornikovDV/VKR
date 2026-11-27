import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('cloud_server graceful shutdown', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    it('closes Socket.IO before forcing telemetry drain and disconnecting database once on repeated signals', async () => {
        const callOrder: string[] = [];
        const closeSocketIOMock = vi.fn(async () => {
            callOrder.push('closeSocketIO');
        });
        const drainMock = vi.fn(async (opts?: { force?: boolean }) => {
            callOrder.push(`drain:${opts?.force === true}`);
        });
        const disconnectDatabaseMock = vi.fn(async () => {
            callOrder.push('disconnectDatabase');
        });
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

        vi.doMock('../../src/config/env', () => ({
            ENV: {
                NODE_ENV: 'test',
                HOST: '127.0.0.1',
                PORT: 4000,
                MONGO_URI: 'mongodb://localhost:27017/vkr_scada_test',
                JWT_SECRET: 'test-secret',
                CORS_ORIGINS: ['http://localhost:3000'],
                REQUEST_BODY_LIMIT: '10mb',
            },
        }));
        vi.doMock('../../src/database/mongoose', () => ({
            connectDatabase: vi.fn(),
            disconnectDatabase: disconnectDatabaseMock,
        }));
        vi.doMock('../../src/models/Telemetry', () => ({
            ensureTelemetryCollection: vi.fn(),
        }));
        vi.doMock('../../src/socket/io', () => ({
            initSocketIO: vi.fn(),
            closeSocketIO: closeSocketIOMock,
        }));
        vi.doMock('../../src/services/telemetry-aggregator.service', () => ({
            TelemetryAggregatorService: {
                drain: drainMock,
            },
        }));
        vi.doMock('../../src/api/swagger', () => ({
            setupSwagger: vi.fn(),
        }));
        vi.doMock('../../src/scripts/seed', () => ({
            provisionDefaultAdmin: vi.fn(),
        }));

        const { shutdown } = await import('../../src/app');

        await Promise.all([shutdown('SIGINT'), shutdown('SIGTERM')]);

        expect(closeSocketIOMock).toHaveBeenCalledTimes(1);
        expect(drainMock).toHaveBeenCalledTimes(1);
        expect(drainMock).toHaveBeenCalledWith({ force: true });
        expect(disconnectDatabaseMock).toHaveBeenCalledTimes(1);
        expect(callOrder).toEqual(['closeSocketIO', 'drain:true', 'disconnectDatabase']);
        expect(exitSpy).toHaveBeenCalledWith(0);

        exitSpy.mockRestore();
    });
});
