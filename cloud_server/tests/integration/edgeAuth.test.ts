import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { ENV } from '../../src/config/env';
import { connectDatabase, disconnectDatabase } from '../../src/database/mongoose';
import { EdgeServer } from '../../src/models/EdgeServer';
import { User } from '../../src/models/User';
import { getConnectedEdgeSocketCount } from '../../src/socket/io';
import { generateEdgeSessionToken } from '../../src/services/edge-lifecycle.domain';
import {
    cleanupClientSockets,
    connectEdgeExpectingError,
    connectEdgeSocket,
    createAdminSession,
    ensureServerListening,
    registerEdge,
    rotateEdgeCredential,
    stopServerIfStarted,
} from './edge-socket.helpers';

describe('Edge socket auth runtime path with session token', () => {
    let socketBaseUrl = '';
    let startedSocketServer = false;
    const activeSockets = new Set<import('socket.io-client').Socket>();

    beforeAll(async () => {
        await connectDatabase();
        const listening = await ensureServerListening();
        socketBaseUrl = listening.socketBaseUrl;
        startedSocketServer = listening.startedSocketServer;
    });

    afterAll(async () => {
        await cleanupClientSockets(activeSockets);
        await EdgeServer.deleteMany({});
        await User.deleteMany({});
        await stopServerIfStarted(startedSocketServer);
        await disconnectDatabase();
    });

    beforeEach(async () => {
        await cleanupClientSockets(activeSockets);
        await EdgeServer.deleteMany({});
        await User.deleteMany({});
    });

    afterEach(async () => {
        await cleanupClientSockets(activeSockets);
    });

    it('accepts /edge connect with a valid session token', async () => {
        const { adminToken } = await createAdminSession('edge_socket_session_admin@test.com');
        const registered = await registerEdge(adminToken, 'Edge Session Auth');

        const sessionToken = generateEdgeSessionToken(registered.edgeId);

        const edgeSocket = await connectEdgeSocket(socketBaseUrl, activeSockets, {
            edgeId: registered.edgeId,
            sessionToken,
        });

        expect(edgeSocket.connected).toBe(true);
        expect(getConnectedEdgeSocketCount(registered.edgeId)).toBe(1);
    });
    
    it('accepts /edge connect with a valid version-bound session token', async () => {
        const { adminToken } = await createAdminSession('edge_socket_versioned_session_admin@test.com');
        const registered = await registerEdge(adminToken, 'Edge Session Auth Versioned');

        const sessionToken = generateEdgeSessionToken(
            registered.edgeId,
            '15m',
            registered.credentialVersion,
        );

        const edgeSocket = await connectEdgeSocket(socketBaseUrl, activeSockets, {
            edgeId: registered.edgeId,
            sessionToken,
        });

        expect(edgeSocket.connected).toBe(true);
        expect(getConnectedEdgeSocketCount(registered.edgeId)).toBe(1);
    });

    it('rejects /edge connect with an invalid session token', async () => {
        const { adminToken } = await createAdminSession('edge_socket_invalid_session_admin@test.com');
        const registered = await registerEdge(adminToken, 'Edge Session Auth Invalid');

        const connectError = await connectEdgeExpectingError(socketBaseUrl, activeSockets, {
            edgeId: registered.edgeId,
            sessionToken: 'invalid.token.here',
        });

        expect(connectError).toBe('invalid_credential');
        expect(getConnectedEdgeSocketCount(registered.edgeId)).toBe(0);
    });

    it('rejects /edge connect when session token credentialVersion is stale', async () => {
        const { adminToken } = await createAdminSession('edge_socket_stale_version_admin@test.com');
        const registered = await registerEdge(adminToken, 'Edge Session Auth Stale Version');

        const staleSessionToken = generateEdgeSessionToken(
            registered.edgeId,
            '15m',
            registered.credentialVersion,
        );

        await rotateEdgeCredential(adminToken, registered.edgeId);

        const connectError = await connectEdgeExpectingError(socketBaseUrl, activeSockets, {
            edgeId: registered.edgeId,
            sessionToken: staleSessionToken,
        });

        expect(connectError).toBe('invalid_credential');
        expect(getConnectedEdgeSocketCount(registered.edgeId)).toBe(0);
    });

    it('rejects /edge connect when session token has non-edge_session tokenType', async () => {
        const { adminToken } = await createAdminSession('edge_socket_wrong_type_admin@test.com');
        const registered = await registerEdge(adminToken, 'Edge Session Auth Wrong Type');

        const wrongTypeToken = jwt.sign(
            {
                edgeId: registered.edgeId,
                tokenType: 'user_access',
                credentialVersion: registered.credentialVersion,
            },
            ENV.JWT_SECRET,
            { expiresIn: '15m' },
        );

        const connectError = await connectEdgeExpectingError(socketBaseUrl, activeSockets, {
            edgeId: registered.edgeId,
            sessionToken: wrongTypeToken,
        });

        expect(connectError).toBe('invalid_credential');
        expect(getConnectedEdgeSocketCount(registered.edgeId)).toBe(0);
    });
});
