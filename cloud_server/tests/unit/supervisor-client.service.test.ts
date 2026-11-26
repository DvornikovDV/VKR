import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENV } from '../../src/config/env';
import {
    applyEdgeConfigToSupervisor,
    stopEdgeInSupervisor,
} from '../../src/services/supervisor-client.service';

vi.mock('../../src/config/env', () => ({
    ENV: {
        SUPERVISOR_INTERNAL_URL: 'http://localhost:8081',
        INFRA_TOKEN: 'super-secret-infra-token',
    },
}));

describe('supervisor-client.service', () => {
    beforeEach(() => {
        (ENV as { SUPERVISOR_INTERNAL_URL?: string }).SUPERVISOR_INTERNAL_URL = 'http://localhost:8081';
        (ENV as { INFRA_TOKEN?: string }).INFRA_TOKEN = 'super-secret-infra-token';
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('applyEdgeConfigToSupervisor sends Bearer INFRA_TOKEN, headers, body, and AbortSignal.timeout', async () => {
        const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValueOnce({
            ok: true,
            status: 200,
        } as Response);

        const result = await applyEdgeConfigToSupervisor({
            edgeId: 'edge-1',
            yamlPayload: 'runtime:\n  edgeId: edge-1\n',
            sessionToken: 'session-jwt',
            pollingEnabled: false,
        });

        expect(result).toEqual({ ok: true, status: 200 });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('http://localhost:8081/api/internal/supervisor/apply/edge-1');
        expect(init?.method).toBe('POST');
        expect(init?.body).toBe('runtime:\n  edgeId: edge-1\n');
        expect(init?.headers).toEqual({
            Authorization: 'Bearer super-secret-infra-token',
            'Content-Type': 'application/x-yaml',
            'X-Session-Token': 'session-jwt',
            'X-Polling-Enabled': 'false',
        });
        expect(init?.signal).toBeInstanceOf(AbortSignal);
    });

    it('applyEdgeConfigToSupervisor propagates non-2xx JSON error and never logs INFRA_TOKEN', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(global, 'fetch').mockResolvedValueOnce({
            ok: false,
            status: 400,
            text: async () => JSON.stringify({ error: 'invalid yaml' }),
        } as Response);

        const result = await applyEdgeConfigToSupervisor({
            edgeId: 'edge-1',
            yamlPayload: 'bad',
            sessionToken: 'session-jwt',
            pollingEnabled: true,
        });

        expect(result).toEqual({ ok: false, status: 400, error: 'invalid yaml' });
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('super-secret-infra-token');
    });

    it('applyEdgeConfigToSupervisor returns 503 when Supervisor is unreachable or times out', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('ECONNREFUSED'));

        const result = await applyEdgeConfigToSupervisor({
            edgeId: 'edge-1',
            yamlPayload: 'yaml',
            sessionToken: 'session-jwt',
            pollingEnabled: true,
        });

        expect(result).toEqual({
            ok: false,
            status: 503,
            error: 'Edge Supervisor is unreachable',
            unreachable: true,
        });
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('super-secret-infra-token');
    });

    it('stopEdgeInSupervisor sends DELETE with Bearer INFRA_TOKEN and stays warning-only on failure', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const fetchMock = vi
            .spyOn(global, 'fetch')
            .mockResolvedValueOnce({ ok: true, status: 200 } as Response)
            .mockResolvedValueOnce({
                ok: false,
                status: 404,
                text: async () => 'edgeId not found',
            } as Response)
            .mockRejectedValueOnce(new Error('timeout'));

        const okResult = await stopEdgeInSupervisor('edge-2');
        expect(okResult).toEqual({ ok: true, status: 200 });
        expect(fetchMock.mock.calls[0]?.[0]).toBe(
            'http://localhost:8081/api/internal/supervisor/stop/edge-2',
        );
        expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('DELETE');
        expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
            Authorization: 'Bearer super-secret-infra-token',
        });
        expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);

        const notFoundResult = await stopEdgeInSupervisor('edge-2');
        expect(notFoundResult).toEqual({ ok: false, status: 404, error: 'edgeId not found' });

        const offlineResult = await stopEdgeInSupervisor('edge-2');
        expect(offlineResult).toEqual({
            ok: false,
            status: 503,
            error: 'Edge Supervisor is unreachable',
            unreachable: true,
        });
        expect(warnSpy).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('super-secret-infra-token');
    });
});
