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
    connectEdgeSocket,
    cleanupClientSockets,
    waitForEvent,
} from './edge-socket.helpers';
import type { Socket as ClientSocket } from 'socket.io-client';

describe('Edge Configuration Delivery API', () => {
    let adminToken: string;
    let userToken: string;
    let edgeId: string;
    let credentialSecret: string;
    let socketBaseUrl: string;
    let startedSocketServer: boolean;
    const activeSockets = new Set<ClientSocket>();

    beforeAll(async () => {
        await connectDatabase();
        const adminSession = await createAdminSession('admin-config-delivery@example.com');
        adminToken = adminSession.adminToken;
        const userSession = await createUserSession('user-config-delivery@example.com');
        userToken = userSession.userToken;

        const serverInfo = await ensureServerListening();
        socketBaseUrl = serverInfo.socketBaseUrl;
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
        credentialSecret = edge.credentialSecret;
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
        } as any);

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
        
        expect([200, 202]).toContain(response.status);
        expect(response.body.status).toBe('applied');

        // Check status route
        const statusResponse = await request(app)
            .get(`/api/admin/edge-servers/${edgeId}/config/operations/${response.body.operationId}`)
            .set('Authorization', `Bearer ${adminToken}`);
        
        expect(statusResponse.status).toBe(200);
        expect(statusResponse.body.status).toBe('applied');
    });


});
