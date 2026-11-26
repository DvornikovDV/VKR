import jwt from 'jsonwebtoken';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app';
import { ENV } from '../../src/config/env';
import { connectDatabase, disconnectDatabase } from '../../src/database/mongoose';
import { EdgeServer } from '../../src/models/EdgeServer';
import { User } from '../../src/models/User';
import { EdgeConfiguration } from '../../src/models/EdgeConfiguration';
import {
    createAdminSession,
    createUserSession,
    registerEdge,
    ensureServerListening,
    stopServerIfStarted,
    cleanupClientSockets,
} from './edge-socket.helpers';
import type { Socket as ClientSocket } from 'socket.io-client';

describe('Edge Configuration Delivery API', () => {
    let adminToken: string;
    let userToken: string;
    let edgeId: string;
    let startedSocketServer: boolean;
    const activeSockets = new Set<ClientSocket>();

    beforeAll(async () => {
        await connectDatabase();
        const adminSession = await createAdminSession('admin-config-delivery@example.com');
        adminToken = adminSession.adminToken;
        const userSession = await createUserSession('user-config-delivery@example.com');
        userToken = userSession.userToken;

        const serverInfo = await ensureServerListening();
        startedSocketServer = serverInfo.startedSocketServer;
    });

    afterAll(async () => {
        await cleanupClientSockets(activeSockets);
        await Promise.all([EdgeServer.deleteMany({}), User.deleteMany({}), EdgeConfiguration.deleteMany({})]);
        await stopServerIfStarted(startedSocketServer);
        await disconnectDatabase();
    });

    beforeEach(async () => {
        const edge = await registerEdge(adminToken, 'Config Delivery Edge');
        edgeId = edge.edgeId;
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await cleanupClientSockets(activeSockets);
    });

    it('denies configuration submission from non-admin users', async () => {
        const response = await request(app)
            .put(`/api/admin/edge-servers/${edgeId}/config`)
            .set('Authorization', `Bearer ${userToken}`)
            .set('Idempotency-Key', 'test-key-1')
            .set('Content-Type', 'text/plain')
            .send('some-yaml');

        expect(response.status).toBe(403);
    });

    it('processes a valid configuration through validation', async () => {
        const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({})
        } as unknown as globalThis.Response);

        const validYaml = `
runtime:
  edgeId: ${edgeId}
`;

        const submitPromise = request(app)
            .put(`/api/admin/edge-servers/${edgeId}/config`)
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Idempotency-Key', 'test-key-valid')
            .set('Content-Type', 'text/plain')
            .send(validYaml);

        const response = await submitPromise;
        expect(fetchMock).toHaveBeenCalledWith(
            expect.stringContaining(`/api/internal/supervisor/apply/${edgeId}`),
            expect.objectContaining({ method: 'POST', body: validYaml })
        );

        const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
        const decoded = jwt.verify(headers['X-Session-Token'], ENV.JWT_SECRET) as {
            edgeId: string;
            tokenType?: string;
            credentialVersion?: number;
            iat?: number;
            exp?: number;
        };
        expect(decoded.edgeId).toBe(edgeId);
        expect(decoded.tokenType).toBe('edge_session');
        expect(decoded.credentialVersion).toBe(1);
        expect(decoded.exp! - decoded.iat!).toBeLessThanOrEqual(15 * 60);
        
        expect(response.status).toBe(200);
        expect(response.body.status).toBe('success');
        expect(response.body.data).toMatchObject({
            edgeId,
            revision: 1,
            status: 'applied',
        });
        const operationId = response.body.data.operationId as string;
        expect(operationId).toBeTruthy();

        // Check status route
        const statusResponse = await request(app)
            .get(`/api/admin/edge-servers/${edgeId}/config/operations/${operationId}`)
            .set('Authorization', `Bearer ${adminToken}`);

        expect(statusResponse.status).toBe(200);
        expect(statusResponse.body.status).toBe('success');
        expect(statusResponse.body.data).toMatchObject({
            operationId,
            edgeId,
            revision: 1,
            status: 'applied',
        });

        // Check active configuration route
        const activeResponse = await request(app)
            .get(`/api/admin/edge-servers/${edgeId}/config/active`)
            .set('Authorization', `Bearer ${adminToken}`);

        expect(activeResponse.status).toBe(200);
        expect(activeResponse.body.status).toBe('success');
        expect(activeResponse.body.data).toEqual({
            payload: validYaml,
            revision: 1,
        });
    });

    it('returns standard AppError envelope for invalid payload, missing Idempotency-Key, and invalid edgeId', async () => {
        const nonYamlRes = await request(app)
            .put(`/api/admin/edge-servers/${edgeId}/config`)
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Idempotency-Key', 'test-key-json')
            .set('Content-Type', 'application/json')
            .send({ yaml: 'invalid' });

        expect(nonYamlRes.status).toBe(400);
        expect(nonYamlRes.body).toEqual({
            status: 'error',
            code: 'invalid_config_payload',
            message: expect.any(String),
        });

        const missingKeyRes = await request(app)
            .put(`/api/admin/edge-servers/${edgeId}/config`)
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Content-Type', 'text/plain')
            .send('batch:\n  intervalMs: 1000\n');

        expect(missingKeyRes.status).toBe(400);
        expect(missingKeyRes.body).toEqual({
            status: 'error',
            code: 'missing_idempotency_key',
            message: expect.any(String),
        });

        const badIdRes = await request(app)
            .put('/api/admin/edge-servers/not-a-valid-object-id/config')
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Idempotency-Key', 'test-key-bad-id')
            .set('Content-Type', 'text/plain')
            .send('batch:\n  intervalMs: 1000\n');

        expect(badIdRes.status).toBe(400);
        expect(badIdRes.body).toEqual({
            status: 'error',
            code: 'bad_request',
            message: expect.any(String),
        });
    });

    it('rejects invalid YAML from Supervisor without persisting to MongoDB and maps 503 when Supervisor is unreachable', async () => {
        const fetchMock = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce({
                ok: false,
                status: 400,
                text: async () => JSON.stringify({ error: 'invalid yaml syntax at line 2' }),
            } as unknown as globalThis.Response)
            .mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

        const invalidRes = await request(app)
            .put(`/api/admin/edge-servers/${edgeId}/config`)
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Idempotency-Key', 'test-key-invalid-yaml')
            .set('Content-Type', 'text/plain')
            .send('invalid: [yaml');

        expect(invalidRes.status).toBe(400);
        expect(invalidRes.body).toEqual({
            status: 'error',
            code: 'config_validation_failed',
            message: 'invalid yaml syntax at line 2',
        });
        expect(await EdgeConfiguration.countDocuments({ edgeId })).toBe(0);

        const unavailableRes = await request(app)
            .put(`/api/admin/edge-servers/${edgeId}/config`)
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Idempotency-Key', 'test-key-supervisor-down')
            .set('Content-Type', 'text/plain')
            .send('batch:\n  intervalMs: 1000\n');

        expect(unavailableRes.status).toBe(503);
        expect(unavailableRes.body).toEqual({
            status: 'error',
            code: 'supervisor_unavailable',
            message: 'Edge Supervisor is unreachable',
        });
        expect(await EdgeConfiguration.countDocuments({ edgeId })).toBe(0);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('returns 409 idempotency_conflict when reusing Idempotency-Key with different payload', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({}),
        } as unknown as globalThis.Response);

        const firstRes = await request(app)
            .put(`/api/admin/edge-servers/${edgeId}/config`)
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Idempotency-Key', 'test-key-conflict')
            .set('Content-Type', 'text/plain')
            .send('batch:\n  intervalMs: 1000\n');

        expect(firstRes.status).toBe(200);

        const conflictRes = await request(app)
            .put(`/api/admin/edge-servers/${edgeId}/config`)
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Idempotency-Key', 'test-key-conflict')
            .set('Content-Type', 'text/plain')
            .send('batch:\n  intervalMs: 2000\n');

        expect(conflictRes.status).toBe(409);
        expect(conflictRes.body).toEqual({
            status: 'error',
            code: 'idempotency_conflict',
            message: expect.any(String),
        });
    });

    it('returns 404 coded envelopes for missing edge, missing operation, and missing active config', async () => {
        const missingEdgeId = '507f1f77bcf86cd799439011';
        const missingOpId = '507f1f77bcf86cd799439012';

        const missingEdgeRes = await request(app)
            .put(`/api/admin/edge-servers/${missingEdgeId}/config`)
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Idempotency-Key', 'test-key-missing-edge')
            .set('Content-Type', 'text/plain')
            .send('batch:\n  intervalMs: 1000\n');

        expect(missingEdgeRes.status).toBe(404);
        expect(missingEdgeRes.body).toEqual({
            status: 'error',
            code: 'edge_not_found',
            message: expect.any(String),
        });

        const missingOpRes = await request(app)
            .get(`/api/admin/edge-servers/${edgeId}/config/operations/${missingOpId}`)
            .set('Authorization', `Bearer ${adminToken}`);

        expect(missingOpRes.status).toBe(404);
        expect(missingOpRes.body).toEqual({
            status: 'error',
            code: 'operation_not_found',
            message: expect.any(String),
        });

        const missingActiveRes = await request(app)
            .get(`/api/admin/edge-servers/${edgeId}/config/active`)
            .set('Authorization', `Bearer ${adminToken}`);

        expect(missingActiveRes.status).toBe(404);
        expect(missingActiveRes.body).toEqual({
            status: 'error',
            code: 'active_config_not_found',
            message: expect.any(String),
        });
    });


});
