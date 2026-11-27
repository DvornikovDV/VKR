import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelemetryAggregatorService } from '../../src/services/telemetry-aggregator.service';
import { _resetIO, closeSocketIO, isServerShuttingDown } from '../../src/socket/io';

describe('socket/io shutdown state', () => {
    afterEach(() => {
        _resetIO();
        vi.restoreAllMocks();
    });

    it('marks server as shutting down, clears drain loop, and resets cleanly', async () => {
        expect(isServerShuttingDown()).toBe(false);

        const fakeHttpServer = {
            listening: true,
            close: vi.fn((cb?: () => void) => cb?.()),
            closeAllConnections: vi.fn(),
        };
        const resetSpy = vi.spyOn(TelemetryAggregatorService, 'resetForTests');

        await closeSocketIO(fakeHttpServer as never);

        expect(isServerShuttingDown()).toBe(true);
        expect(fakeHttpServer.closeAllConnections).toHaveBeenCalledTimes(1);
        expect(fakeHttpServer.close).toHaveBeenCalledTimes(1);

        _resetIO();
        expect(isServerShuttingDown()).toBe(false);
        expect(resetSpy).toHaveBeenCalled();
    });
});
