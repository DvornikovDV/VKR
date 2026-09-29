import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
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

    it('processes a valid configuration through validation and staging', async () => {
        const edgeSocket = await connectEdgeSocket(socketBaseUrl, activeSockets, {
            edgeId,
            credentialSecret,
        });

        const validYaml = `
runtime:
  edgeId: ${edgeId}
`;

        const submitPromise = fetch(`${socketBaseUrl}/api/admin/edge-servers/${edgeId}/config`, {
            method: 'PUT',
            headers: {
                'Authorization': `Bearer ${adminToken}`,
                'Idempotency-Key': 'test-key-valid',
                'Content-Type': 'text/plain',
            },
            body: validYaml,
        });

        // Edge receives validation request
        const validateRequest = await waitForEvent<any>(edgeSocket, 'config_validate_request');
        expect(validateRequest.edgeId).toBe(edgeId);
        expect(validateRequest.payload).toBe(validYaml);

        // Edge sends validation success
        edgeSocket.emit('config_validate_result', {
            operationId: validateRequest.operationId,
            edgeId: edgeId,
            revision: validateRequest.revision,
            success: true,
        });

        // Edge receives staging request
        const stageRequest = await waitForEvent<any>(edgeSocket, 'config_stage_request');
        expect(stageRequest.operationId).toBe(validateRequest.operationId);

        // Edge sends staging success
        edgeSocket.emit('config_stage_result', {
            operationId: stageRequest.operationId,
            edgeId: edgeId,
            revision: stageRequest.revision,
            success: true,
        });

        const response = await submitPromise;
        
        expect([200, 202]).toContain(response.status);

        // Check status route
        const statusResponse = await request(app)
            .get(`/api/admin/edge-servers/${edgeId}/config/operations/${validateRequest.operationId}`)
            .set('Authorization', `Bearer ${adminToken}`);
        
        expect(statusResponse.status).toBe(200);
        expect(['stored', 'staging', 'staged_for_restart']).toContain(statusResponse.body.status);
    });

    it('leaves accepted and staged configuration unchanged on validation failure', async () => {
        const edgeSocket = await connectEdgeSocket(socketBaseUrl, activeSockets, {
            edgeId,
            credentialSecret,
        });

        const validYaml = `
runtime:
  edgeId: ${edgeId}
# initial valid setup
`;
        const initialSubmit = fetch(`${socketBaseUrl}/api/admin/edge-servers/${edgeId}/config`, {
            method: 'PUT',
            headers: {
                'Authorization': `Bearer ${adminToken}`,
                'Idempotency-Key': 'test-key-initial',
                'Content-Type': 'text/plain',
            },
            body: validYaml,
        });

        const validateReq = await waitForEvent<any>(edgeSocket, 'config_validate_request');
        edgeSocket.emit('config_validate_result', {
            operationId: validateReq.operationId,
            edgeId: edgeId,
            revision: validateReq.revision,
            success: true,
        });

        const stageReq = await waitForEvent<any>(edgeSocket, 'config_stage_request');
        edgeSocket.emit('config_stage_result', {
            operationId: stageReq.operationId,
            edgeId: edgeId,
            revision: stageReq.revision,
            success: true,
        });
        await initialSubmit;

        edgeSocket.emit('config_applied', {
            edgeId: edgeId,
            revision: stageReq.revision,
        });

        // wait briefly for the applied status to settle in DB
        await new Promise(resolve => setTimeout(resolve, 300));

        const invalidYaml = `
runtime:
  edgeId: ${edgeId}
# some invalid stuff that edge rejects
`;

        const submitPromise = fetch(`${socketBaseUrl}/api/admin/edge-servers/${edgeId}/config`, {
            method: 'PUT',
            headers: {
                'Authorization': `Bearer ${adminToken}`,
                'Idempotency-Key': 'test-key-invalid',
                'Content-Type': 'text/plain',
            },
            body: invalidYaml,
        });

        const validateRequest = await waitForEvent<any>(edgeSocket, 'config_validate_request');

        // Edge sends validation failure
        edgeSocket.emit('config_validate_result', {
            operationId: validateRequest.operationId,
            edgeId: edgeId,
            revision: validateRequest.revision,
            success: false,
            error: 'Invalid YAML',
        });

        const response = await submitPromise;
        
        expect(response.status).toBe(400);
        const body = await response.json();
        expect(body.status).toBe('validation_failed');
        
        // Expect no stage request
        let stageRequested = false;
        edgeSocket.on('config_stage_request', () => {
            stageRequested = true;
        });

        await new Promise(resolve => setTimeout(resolve, 500));
        expect(stageRequested).toBe(false);

        // Verify accepted configuration is unchanged
        const acceptedConfig = await EdgeConfiguration.findOne({ 
            edgeId, 
            lifecycleState: { $in: ['stored', 'staging', 'staged_for_restart', 'applied'] } 
        }).sort({ revision: -1 });

        expect(acceptedConfig).not.toBeNull();
        expect(acceptedConfig!.payload).toBe(validYaml);
        expect(acceptedConfig!.revision).toBe(parseInt(validateReq.revision, 10));
    });
});
