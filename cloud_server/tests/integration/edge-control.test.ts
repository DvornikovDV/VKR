import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app';
import { connectDatabase, disconnectDatabase } from '../../src/database/mongoose';
import { EdgeServer } from '../../src/models/EdgeServer';
import { User } from '../../src/models/User';
import {
    cleanupClientSockets,
    connectEdgeSocket,
    createAdminSession,
    createUserSession,
    ensureServerListening,
    registerEdge,
    bindEdgeToUser,
    stopServerIfStarted,
    connectDashboardSocket,
    waitForEdgeStatus,
} from './edge-socket.helpers';
import { type Socket as ClientSocket } from 'socket.io-client';
import { resetActiveEdgeSocketsForTests } from '../../src/socket/events/edge';

let socketBaseUrl = '';
let startedSocketServer = false;
const activeSockets = new Set<ClientSocket>();

let adminToken: string;
let userToken: string;
let userId: string;
let untrustedUserToken: string;

beforeAll(async () => {
    await connectDatabase();
    await User.deleteMany({}).exec();
    await EdgeServer.deleteMany({}).exec();

    const result = await ensureServerListening();
    socketBaseUrl = result.socketBaseUrl;
    startedSocketServer = result.startedSocketServer;

    ({ adminToken } = await createAdminSession('polling_admin@test.com'));
    ({ userId, userToken } = await createUserSession('polling_user@test.com'));
    ({ userToken: untrustedUserToken } = await createUserSession('polling_untrusted@test.com'));
});

afterEach(async () => {
    await cleanupClientSockets(activeSockets);
    resetActiveEdgeSocketsForTests();
    await EdgeServer.deleteMany({}).exec();
});

afterAll(async () => {
    await cleanupClientSockets(activeSockets);
    resetActiveEdgeSocketsForTests();
    await User.deleteMany({}).exec();
    await EdgeServer.deleteMany({}).exec();
    await stopServerIfStarted(startedSocketServer);
    await disconnectDatabase();
});

async function setupEdgeWithUser(): Promise<{ edgeId: string; credentialSecret: string }> {
    const { edgeId, credentialSecret } = await registerEdge(adminToken, 'Polling Control Edge');
    await bindEdgeToUser(adminToken, edgeId, userId);
    return { edgeId, credentialSecret };
}

describe('POST /api/edge-servers/:edgeId/polling-control', () => {
    it('T012: Trusted user can stop and start polling, updates DB, and emits WS commands', async () => {
        const { edgeId, credentialSecret } = await setupEdgeWithUser();
        
        const edgeSocket = await connectEdgeSocket(socketBaseUrl, activeSockets, {
            edgeId,
            credentialSecret,
        });

        const commandPromise = new Promise<{ enabled: boolean }>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('timeout waiting for polling_control')), 3000);
            edgeSocket.once('polling_control', (payload) => {
                clearTimeout(timer);
                resolve(payload);
            });
        });

        const stopRes = await request(app)
            .post(`/api/edge-servers/${edgeId}/polling-control`)
            .set('Authorization', `Bearer ${userToken}`)
            .send({ enabled: false });

        expect(stopRes.status).toBe(200);
        expect(stopRes.body.status).toBe('success');
        expect(stopRes.body.data.pollingEnabled).toBe(false);

        const dbEdge = await EdgeServer.findById(edgeId).exec();
        expect(dbEdge?.pollingEnabled).toBe(false);

        const received = await commandPromise;
        expect(received.enabled).toBe(false);

        const dashboardSocket = await connectDashboardSocket(socketBaseUrl, activeSockets, userToken, edgeId);
        
        edgeSocket.emit('polling_status', { edgeId, pollingEnabled: false });
        
        const edgeStatusPayload = await waitForEdgeStatus(dashboardSocket);
        expect(edgeStatusPayload.pollingEnabled).toBe(false);
        expect(edgeStatusPayload.edgeId).toBe(edgeId);
    });

    it('Untrusted user cannot control polling', async () => {
        const { edgeId } = await setupEdgeWithUser();

        const res = await request(app)
            .post(`/api/edge-servers/${edgeId}/polling-control`)
            .set('Authorization', `Bearer ${untrustedUserToken}`)
            .send({ enabled: false });

        expect(res.status).toBe(403);
    });
});
