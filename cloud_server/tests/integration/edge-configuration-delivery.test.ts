import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app';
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
        vi.spyOn(global, 'fetch').mockResolvedValueOnce({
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
        expect(global.fetch).toHaveBeenCalledWith(
            expect.stringContaining(`/api/internal/supervisor/apply/${edgeId}`),
            expect.objectContaining({ method: 'POST', body: validYaml })
        );
        
        expect([200, 202]).toContain(response.status);
        expect(response.body.status).toBe('stored'); // Transitioned to stored

        // Check status route
        const statusResponse = await request(app)
            .get(`/api/admin/edge-servers/${edgeId}/config/operations/${response.body.operationId}`)
            .set('Authorization', `Bearer ${adminToken}`);
        
        expect(statusResponse.status).toBe(200);
        expect(['stored', 'staging', 'staged_for_restart']).toContain(statusResponse.body.status);
    });

    it('leaves accepted and staged configuration unchanged on validation failure', async () => {
        const validYaml = `
runtime:
  edgeId: ${edgeId}
# initial valid setup
`;
        
        vi.spyOn(global, 'fetch').mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({})
        } as any);

        const initialSubmitResponse = await request(app)
            .put(`/api/admin/edge-servers/${edgeId}/config`)
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Idempotency-Key', 'test-key-initial')
            .set('Content-Type', 'text/plain')
            .send(validYaml);

        expect(initialSubmitResponse.status).toBe(200);
        
        // wait briefly for the applied status to settle in DB
        await new Promise(resolve => setTimeout(resolve, 300));

        const invalidYaml = `
runtime:
  edgeId: ${edgeId}
# some invalid stuff that edge rejects
`;

        vi.spyOn(global, 'fetch').mockResolvedValueOnce({
            ok: false,
            status: 400,
            json: async () => ({ error: 'Invalid YAML' })
        } as any);

        const submitPromise = request(app)
            .put(`/api/admin/edge-servers/${edgeId}/config`)
            .set('Authorization', `Bearer ${adminToken}`)
            .set('Idempotency-Key', 'test-key-invalid')
            .set('Content-Type', 'text/plain')
            .send(invalidYaml);

        const response = await submitPromise;
        
        expect(response.status).toBe(400);
        expect(response.body.error).toBe('Invalid YAML');
        
        // Verify accepted configuration is unchanged
        const acceptedConfig = await EdgeConfiguration.findOne({ 
            edgeId, 
            lifecycleState: { $in: ['stored', 'staging', 'staged_for_restart', 'applied'] } 
        }).sort({ revision: -1 });

        expect(acceptedConfig).not.toBeNull();
        expect(acceptedConfig!.payload).toBe(validYaml);
    });
});
