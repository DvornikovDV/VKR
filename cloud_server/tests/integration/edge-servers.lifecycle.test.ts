import jwt from 'jsonwebtoken';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectDatabase, disconnectDatabase } from '../../src/database/mongoose';
import { app } from '../../src/app';
import { ENV } from '../../src/config/env';
import { EdgeConfiguration } from '../../src/models/EdgeConfiguration';
import { EdgeServer } from '../../src/models/EdgeServer';
import { User } from '../../src/models/User';
import { AuthService } from '../../src/services/auth.service';
import { EdgeServersService } from '../../src/services/edge-servers.service';
import request from 'supertest';

type EdgeCredentialIssueResult = {
    edge: {
        _id: string;
        lifecycleState: 'Active' | 'Blocked';
        availability: { online: boolean; lastSeenAt: string | null };
        persistentCredentialVersion: number | null;
        lastLifecycleEventAt: string | null;
        createdAt: string;
    };
    persistentCredential: {
        edgeId: string;
        credentialSecret: string;
        version: number;
        issuedAt: string;
    };
};

function requireServiceMethod<T extends (...args: never[]) => unknown>(
    name: string,
): T {
    const candidate = (EdgeServersService as unknown as Record<string, unknown>)[name];
    if (typeof candidate !== 'function') {
        throw new Error(`Expected EdgeServersService.${name} to exist`);
    }
    return candidate as T;
}

describe('Edge lifecycle persistence and fleet projections', () => {
    let adminId = '';
    let userId = '';
    let adminToken = '';

    beforeAll(async () => {
        await connectDatabase();
    });

    afterAll(async () => {
        await EdgeConfiguration.deleteMany({});
        await EdgeServer.deleteMany({});
        await User.deleteMany({});
        await disconnectDatabase();
    });

    beforeEach(async () => {
        await EdgeConfiguration.deleteMany({});
        await EdgeServer.deleteMany({});
        await User.deleteMany({});

        const adminAuth = await AuthService.register('edge_lifecycle_admin@test.com', 'password1234');
        await User.findByIdAndUpdate(adminAuth.user._id, {
            role: 'ADMIN',
            subscriptionTier: 'PRO',
        }).exec();
        const adminLogin = await AuthService.login('edge_lifecycle_admin@test.com', 'password1234');
        adminToken = adminLogin.token;
        const user = await User.create({
            email: 'edge_lifecycle_user@test.com',
            passwordHash: 'hash',
            role: 'USER',
            subscriptionTier: 'PRO',
        });

        adminId = adminAuth.user._id.toString();
        userId = user._id.toString();
    });

    it('persists register as Active + offline and projects the edge for both admin and trusted user fleets', async () => {
        const registerEdgeServer = requireServiceMethod<
            (name: string, adminId: string) => Promise<EdgeCredentialIssueResult>
        >('registerEdgeServer');

        const registered = await registerEdgeServer('Lifecycle Edge', adminId);
        await EdgeServersService.assignUserToEdge(registered.edge._id, userId);

        const persisted = await EdgeServer.findById(registered.edge._id).lean().exec();
        expect(persisted?.lifecycleState).toBe('Active');
        expect(persisted?.availability).toEqual({ online: false, lastSeenAt: null });

        const adminFleet = await EdgeServersService.listAllForAdmin();
        expect(adminFleet).toEqual([
            expect.objectContaining({
                _id: registered.edge._id,
                lifecycleState: 'Active',
                availability: { online: false, lastSeenAt: null },
                persistentCredentialVersion: 1,
                lastLifecycleEventAt: expect.any(String),
                createdAt: expect.any(String),
            }),
        ]);

        const userFleet = await EdgeServersService.listForUser(userId);
        expect(userFleet).toEqual([
            expect.objectContaining({
                _id: registered.edge._id,
                lifecycleState: 'Active',
                availability: { online: false, lastSeenAt: null },
                createdAt: expect.any(String),
            }),
        ]);
    });

    it('keeps rotation Active, moves block to Blocked, and returns unblock to Active in persistence and projections', async () => {
        const registerEdgeServer = requireServiceMethod<
            (name: string, adminId: string) => Promise<EdgeCredentialIssueResult>
        >('registerEdgeServer');
        const rotateEdgeCredential = requireServiceMethod<
            (edgeId: string, adminId: string) => Promise<EdgeCredentialIssueResult>
        >('rotateEdgeCredential');
        const blockEdgeServer = requireServiceMethod<
            (edgeId: string, adminId: string) => Promise<{ edge: { lifecycleState: 'Blocked' } }>
        >('blockEdgeServer');
        const unblockEdgeServer = requireServiceMethod<
            (edgeId: string, adminId: string) => Promise<EdgeCredentialIssueResult>
        >('unblockEdgeServer');

        const registered = await registerEdgeServer('Lifecycle State Edge', adminId);
        await EdgeServersService.assignUserToEdge(registered.edge._id, userId);

        const rotated = await rotateEdgeCredential(registered.edge._id, adminId);
        expect(rotated.edge.lifecycleState).toBe('Active');
        expect(rotated.persistentCredential.version).toBe(2);

        const blocked = await blockEdgeServer(registered.edge._id, adminId);
        expect(blocked.edge.lifecycleState).toBe('Blocked');

        let persisted = await EdgeServer.findById(registered.edge._id).lean().exec();
        expect(persisted?.lifecycleState).toBe('Blocked');

        let userFleet = await EdgeServersService.listForUser(userId);
        expect(userFleet).toEqual([
            expect.objectContaining({
                _id: registered.edge._id,
                lifecycleState: 'Blocked',
                availability: { online: false, lastSeenAt: null },
            }),
        ]);

        const unblocked = await unblockEdgeServer(registered.edge._id, adminId);
        expect(unblocked.edge.lifecycleState).toBe('Active');
        expect(unblocked.persistentCredential.version).toBe(3);

        persisted = await EdgeServer.findById(registered.edge._id).lean().exec();
        expect(persisted?.lifecycleState).toBe('Active');
        expect(persisted?.persistentCredential).toMatchObject({
            version: 3,
        });

        userFleet = await EdgeServersService.listForUser(userId);
        expect(userFleet).toEqual([
            expect.objectContaining({
                _id: registered.edge._id,
                lifecycleState: 'Active',
                availability: { online: false, lastSeenAt: null },
                createdAt: expect.any(String),
            }),
        ]);
    });

    it('returns contract-aligned lifecycle responses with string timestamps and wrapped block payload', async () => {
        const registerResponse = await request(app)
            .post('/api/edge-servers')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ name: 'Lifecycle Contract Edge' });

        expect(registerResponse.status).toBe(201);
        expect(registerResponse.body.data.edge).toEqual(
            expect.objectContaining({
                lifecycleState: 'Active',
                availability: { online: false, lastSeenAt: null },
                lastLifecycleEventAt: expect.any(String),
                createdAt: expect.any(String),
            }),
        );

        const edgeId = registerResponse.body.data.edge._id as string;
        const blockResponse = await request(app)
            .post(`/api/edge-servers/${edgeId}/block`)
            .set('Authorization', `Bearer ${adminToken}`);

        expect(blockResponse.status).toBe(200);
        expect(blockResponse.body).toEqual({
            status: 'success',
            data: {
                edge: expect.objectContaining({
                    _id: edgeId,
                    lifecycleState: 'Blocked',
                    availability: { online: false, lastSeenAt: null },
                    lastLifecycleEventAt: expect.any(String),
                    createdAt: expect.any(String),
                }),
            },
        });
    });

    describe('Supervisor /stop synchronization on block and delete', () => {
        const TEST_SUPERVISOR_URL = 'http://127.0.0.1:8081';
        const TEST_INFRA_TOKEN = 'test-lifecycle-infra-secret-token';
        let originalSupervisorUrl: string | undefined;
        let originalInfraToken: string | undefined;

        beforeEach(() => {
            originalSupervisorUrl = ENV.SUPERVISOR_INTERNAL_URL;
            originalInfraToken = ENV.INFRA_TOKEN;
            (ENV as { SUPERVISOR_INTERNAL_URL?: string }).SUPERVISOR_INTERNAL_URL = TEST_SUPERVISOR_URL;
            (ENV as { INFRA_TOKEN?: string }).INFRA_TOKEN = TEST_INFRA_TOKEN;
        });

        afterEach(() => {
            vi.restoreAllMocks();
            (ENV as { SUPERVISOR_INTERNAL_URL?: string }).SUPERVISOR_INTERNAL_URL = originalSupervisorUrl;
            (ENV as { INFRA_TOKEN?: string }).INFRA_TOKEN = originalInfraToken;
        });

        it('blockEdgeServer persists Blocked before calling Supervisor /stop with Bearer INFRA_TOKEN', async () => {
            const registered = await EdgeServersService.registerEdgeServer('Stop On Block Edge', adminId);
            const edgeId = registered.edge._id;
            let persistedStateAtStopCall: string | undefined;

            const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async () => {
                const snapshot = await EdgeServer.findById(edgeId).select('lifecycleState').lean().exec();
                persistedStateAtStopCall = snapshot?.lifecycleState;
                return { ok: true, status: 200 } as Response;
            });

            const blocked = await EdgeServersService.blockEdgeServer(edgeId, adminId);

            expect(blocked.edge.lifecycleState).toBe('Blocked');
            expect(persistedStateAtStopCall).toBe('Blocked');
            expect(fetchMock).toHaveBeenCalledTimes(1);
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe(`${TEST_SUPERVISOR_URL}/api/internal/supervisor/stop/${edgeId}`);
            expect(init?.method).toBe('DELETE');
            expect(init?.headers).toEqual({
                Authorization: `Bearer ${TEST_INFRA_TOKEN}`,
            });
            expect(init?.signal).toBeInstanceOf(AbortSignal);
        });

        it('blockEdgeServer preserves Blocked DB mutation and logs warning without leaking INFRA_TOKEN on Supervisor non-2xx or network failure', async () => {
            const edgeNon2xx = await EdgeServersService.registerEdgeServer('Block Non2xx Edge', adminId);
            const edgeOffline = await EdgeServersService.registerEdgeServer('Block Offline Edge', adminId);
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

            vi.spyOn(global, 'fetch')
                .mockResolvedValueOnce({
                    ok: false,
                    status: 500,
                    text: async () => 'supervisor stop failed',
                } as Response)
                .mockRejectedValueOnce(new Error('ECONNREFUSED'));

            const blockRes = await request(app)
                .post(`/api/edge-servers/${edgeNon2xx.edge._id}/block`)
                .set('Authorization', `Bearer ${adminToken}`);
            expect(blockRes.status).toBe(200);
            expect(blockRes.body.data.edge.lifecycleState).toBe('Blocked');

            const offlineBlocked = await EdgeServersService.blockEdgeServer(edgeOffline.edge._id, adminId);
            expect(offlineBlocked.edge.lifecycleState).toBe('Blocked');

            const [persistedNon2xx, persistedOffline] = await Promise.all([
                EdgeServer.findById(edgeNon2xx.edge._id).lean().exec(),
                EdgeServer.findById(edgeOffline.edge._id).lean().exec(),
            ]);
            expect(persistedNon2xx?.lifecycleState).toBe('Blocked');
            expect(persistedOffline?.lifecycleState).toBe('Blocked');

            expect(warnSpy).toHaveBeenCalledTimes(2);
            expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(TEST_INFRA_TOKEN);
        });

        it('deleteEdgeServer sends DELETE /stop with Bearer INFRA_TOKEN and removes DB records', async () => {
            const registered = await EdgeServersService.registerEdgeServer('Stop On Delete Edge', adminId);
            const edgeId = registered.edge._id;
            await EdgeConfiguration.create({
                edgeId,
                revision: 1,
                payloadFingerprint: 'fp-delete-1',
                payload: 'runtime:\n  edgeId: test\n',
                requestedBy: adminId,
                idempotencyKey: 'idem-delete-1',
                lifecycleState: 'applied',
            });

            const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValueOnce({
                ok: true,
                status: 200,
            } as Response);

            const res = await request(app)
                .delete(`/api/admin/edge-servers/${edgeId}`)
                .set('Authorization', `Bearer ${adminToken}`);

            expect(res.status).toBe(200);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe(`${TEST_SUPERVISOR_URL}/api/internal/supervisor/stop/${edgeId}`);
            expect(init?.method).toBe('DELETE');
            expect(init?.headers).toEqual({
                Authorization: `Bearer ${TEST_INFRA_TOKEN}`,
            });
            expect(init?.signal).toBeInstanceOf(AbortSignal);

            expect(await EdgeServer.findById(edgeId).exec()).toBeNull();
            expect(await EdgeConfiguration.countDocuments({ edgeId }).exec()).toBe(0);
        });

        it('deleteEdgeServer completes DB deletion and logs warning without leaking INFRA_TOKEN when Supervisor returns 404/500 or is unreachable', async () => {
            const edge404 = await EdgeServersService.registerEdgeServer('Delete 404 Edge', adminId);
            const edgeOffline = await EdgeServersService.registerEdgeServer('Delete Offline Edge', adminId);
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

            vi.spyOn(global, 'fetch')
                .mockResolvedValueOnce({
                    ok: false,
                    status: 404,
                    text: async () => 'context not running',
                } as Response)
                .mockRejectedValueOnce(new Error('ETIMEDOUT'));

            await EdgeServersService.deleteEdgeServer(edge404.edge._id, adminId);
            await EdgeServersService.deleteEdgeServer(edgeOffline.edge._id, adminId);

            expect(await EdgeServer.findById(edge404.edge._id).exec()).toBeNull();
            expect(await EdgeServer.findById(edgeOffline.edge._id).exec()).toBeNull();

            expect(warnSpy).toHaveBeenCalledTimes(2);
            expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(TEST_INFRA_TOKEN);
        });
    });

    describe('Supervisor /apply synchronization on unblock', () => {
        const TEST_SUPERVISOR_URL = 'http://127.0.0.1:8081';
        const TEST_INFRA_TOKEN = 'test-unblock-infra-secret-token';
        let originalSupervisorUrl: string | undefined;
        let originalInfraToken: string | undefined;
        let originalSessionTtl: string;

        beforeEach(() => {
            originalSupervisorUrl = ENV.SUPERVISOR_INTERNAL_URL;
            originalInfraToken = ENV.INFRA_TOKEN;
            originalSessionTtl = ENV.EDGE_SESSION_TOKEN_TTL;
            (ENV as { SUPERVISOR_INTERNAL_URL?: string }).SUPERVISOR_INTERNAL_URL = TEST_SUPERVISOR_URL;
            (ENV as { INFRA_TOKEN?: string }).INFRA_TOKEN = TEST_INFRA_TOKEN;
            (ENV as { EDGE_SESSION_TOKEN_TTL: string }).EDGE_SESSION_TOKEN_TTL = '15m';
        });

        afterEach(() => {
            vi.restoreAllMocks();
            (ENV as { SUPERVISOR_INTERNAL_URL?: string }).SUPERVISOR_INTERNAL_URL = originalSupervisorUrl;
            (ENV as { INFRA_TOKEN?: string }).INFRA_TOKEN = originalInfraToken;
            (ENV as { EDGE_SESSION_TOKEN_TTL: string }).EDGE_SESSION_TOKEN_TTL = originalSessionTtl;
        });

        it('unblockEdgeServer calls Supervisor /apply with Bearer INFRA_TOKEN and version-bound X-Session-Token when an applied config exists', async () => {
            const registered = await EdgeServersService.registerEdgeServer('Apply On Unblock Edge', adminId);
            const edgeId = registered.edge._id;
            await EdgeServer.findByIdAndUpdate(edgeId, { $set: { pollingEnabled: false } }).exec();

            const appliedYaml = `runtime:\n  edgeId: ${edgeId}\n`;
            await EdgeConfiguration.create({
                edgeId,
                revision: 1,
                payloadFingerprint: 'fp-unblock-apply-1',
                payload: appliedYaml,
                requestedBy: adminId,
                idempotencyKey: 'idem-unblock-apply-1',
                lifecycleState: 'applied',
            });

            vi.spyOn(global, 'fetch').mockResolvedValueOnce({ ok: true, status: 200 } as Response);
            await EdgeServersService.blockEdgeServer(edgeId, adminId);
            vi.restoreAllMocks();

            const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValueOnce({
                ok: true,
                status: 200,
            } as Response);

            const unblocked = await EdgeServersService.unblockEdgeServer(edgeId, adminId);

            expect(unblocked.edge.lifecycleState).toBe('Active');
            expect(unblocked.persistentCredential.version).toBe(2);
            expect(fetchMock).toHaveBeenCalledTimes(1);

            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe(`${TEST_SUPERVISOR_URL}/api/internal/supervisor/apply/${edgeId}`);
            expect(init?.method).toBe('POST');
            expect(init?.body).toBe(appliedYaml);
            expect(init?.signal).toBeInstanceOf(AbortSignal);

            const headers = init?.headers as Record<string, string>;
            expect(headers.Authorization).toBe(`Bearer ${TEST_INFRA_TOKEN}`);
            expect(headers['Content-Type']).toBe('application/x-yaml');
            expect(headers['X-Polling-Enabled']).toBe('false');
            expect(typeof headers['X-Session-Token']).toBe('string');

            const decoded = jwt.verify(headers['X-Session-Token'], ENV.JWT_SECRET) as {
                edgeId: string;
                tokenType?: string;
                credentialVersion?: number;
                iat?: number;
                exp?: number;
            };
            expect(decoded.edgeId).toBe(edgeId);
            expect(decoded.tokenType).toBe('edge_session');
            expect(decoded.credentialVersion).toBe(2);
            expect(decoded.exp! - decoded.iat!).toBeLessThanOrEqual(15 * 60);
        });

        it('unblockEdgeServer skips Supervisor /apply when no applied configuration exists', async () => {
            const registered = await EdgeServersService.registerEdgeServer('No Config Unblock Edge', adminId);
            const edgeId = registered.edge._id;

            vi.spyOn(global, 'fetch').mockResolvedValueOnce({ ok: true, status: 200 } as Response);
            await EdgeServersService.blockEdgeServer(edgeId, adminId);
            vi.restoreAllMocks();

            const fetchMock = vi.spyOn(global, 'fetch');

            const unblocked = await EdgeServersService.unblockEdgeServer(edgeId, adminId);

            expect(unblocked.edge.lifecycleState).toBe('Active');
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('unblockEdgeServer preserves Active DB mutation and logs warning without leaking INFRA_TOKEN on Supervisor non-2xx or network failure', async () => {
            const edgeNon2xx = await EdgeServersService.registerEdgeServer('Unblock Non2xx Edge', adminId);
            const edgeOffline = await EdgeServersService.registerEdgeServer('Unblock Offline Edge', adminId);

            await EdgeConfiguration.create([
                {
                    edgeId: edgeNon2xx.edge._id,
                    revision: 1,
                    payloadFingerprint: 'fp-unblock-non2xx',
                    payload: `runtime:\n  edgeId: ${edgeNon2xx.edge._id}\n`,
                    requestedBy: adminId,
                    idempotencyKey: 'idem-unblock-non2xx',
                    lifecycleState: 'applied',
                },
                {
                    edgeId: edgeOffline.edge._id,
                    revision: 1,
                    payloadFingerprint: 'fp-unblock-offline',
                    payload: `runtime:\n  edgeId: ${edgeOffline.edge._id}\n`,
                    requestedBy: adminId,
                    idempotencyKey: 'idem-unblock-offline',
                    lifecycleState: 'applied',
                },
            ]);

            vi.spyOn(global, 'fetch')
                .mockResolvedValueOnce({ ok: true, status: 200 } as Response)
                .mockResolvedValueOnce({ ok: true, status: 200 } as Response);
            await EdgeServersService.blockEdgeServer(edgeNon2xx.edge._id, adminId);
            await EdgeServersService.blockEdgeServer(edgeOffline.edge._id, adminId);
            vi.restoreAllMocks();

            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            vi.spyOn(global, 'fetch')
                .mockResolvedValueOnce({
                    ok: false,
                    status: 500,
                    text: async () => 'supervisor apply failed',
                } as Response)
                .mockRejectedValueOnce(new Error('ECONNREFUSED'));

            const unblockRes = await request(app)
                .post(`/api/edge-servers/${edgeNon2xx.edge._id}/unblock`)
                .set('Authorization', `Bearer ${adminToken}`);
            expect(unblockRes.status).toBe(200);
            expect(unblockRes.body.data.edge.lifecycleState).toBe('Active');

            const offlineUnblocked = await EdgeServersService.unblockEdgeServer(edgeOffline.edge._id, adminId);
            expect(offlineUnblocked.edge.lifecycleState).toBe('Active');

            const [persistedNon2xx, persistedOffline] = await Promise.all([
                EdgeServer.findById(edgeNon2xx.edge._id).lean().exec(),
                EdgeServer.findById(edgeOffline.edge._id).lean().exec(),
            ]);
            expect(persistedNon2xx?.lifecycleState).toBe('Active');
            expect(persistedNon2xx?.persistentCredential?.version).toBe(2);
            expect(persistedOffline?.lifecycleState).toBe('Active');
            expect(persistedOffline?.persistentCredential?.version).toBe(2);

            expect(warnSpy).toHaveBeenCalledTimes(2);
            expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(TEST_INFRA_TOKEN);
        });
    });
});
