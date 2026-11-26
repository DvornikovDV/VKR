import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../src/app';
import { ENV } from '../../src/config/env';
import { connectDatabase, disconnectDatabase } from '../../src/database/mongoose';
import { EdgeConfiguration } from '../../src/models/EdgeConfiguration';
import { EdgeServer } from '../../src/models/EdgeServer';
import { User } from '../../src/models/User';

const TEST_INFRA_TOKEN = 'test-internal-infra-token-batch3';

describe('Internal Edge Nodes API (/api/internal/edge-nodes)', () => {
    let originalInfraToken: string | undefined;
    let requesterId: mongoose.Types.ObjectId;

    beforeAll(async () => {
        originalInfraToken = ENV.INFRA_TOKEN;
        (ENV as { INFRA_TOKEN?: string }).INFRA_TOKEN = TEST_INFRA_TOKEN;
        await connectDatabase();
    });

    afterAll(async () => {
        await Promise.all([
            EdgeConfiguration.deleteMany({}),
            EdgeServer.deleteMany({}),
            User.deleteMany({}),
        ]);
        (ENV as { INFRA_TOKEN?: string }).INFRA_TOKEN = originalInfraToken;
        await disconnectDatabase();
    });

    beforeEach(async () => {
        (ENV as { INFRA_TOKEN?: string }).INFRA_TOKEN = TEST_INFRA_TOKEN;
        await Promise.all([
            EdgeConfiguration.deleteMany({}),
            EdgeServer.deleteMany({}),
            User.deleteMany({}),
        ]);
        const user = await User.create({
            email: 'internal_edge_nodes_admin@test.com',
            passwordHash: 'hash',
            role: 'ADMIN',
            subscriptionTier: 'PRO',
        });
        requesterId = user._id;
    });

    describe('GET /api/internal/edge-nodes/:nodeId/configs', () => {
        it('rejects unauthenticated or unauthorized requests via infraAuth', async () => {
            const missingAuth = await request(app).get('/api/internal/edge-nodes/vps-1/configs');
            expect(missingAuth.status).toBe(401);

            const wrongAuth = await request(app)
                .get('/api/internal/edge-nodes/vps-1/configs')
                .set('Authorization', 'Bearer wrong-token');
            expect(wrongAuth.status).toBe(403);
        });

        it('excludes Blocked edges and issues short-lived versioned session tokens for Active edges', async () => {
            const activeEdge = await EdgeServer.create({
                name: 'Active Edge',
                lifecycleState: 'Active',
                pollingEnabled: false,
                persistentCredential: {
                    version: 3,
                    secretHash: 'hash-active',
                    issuedAt: new Date(),
                    lastAcceptedAt: null,
                },
            });
            const blockedEdge = await EdgeServer.create({
                name: 'Blocked Edge',
                lifecycleState: 'Blocked',
                pollingEnabled: true,
                persistentCredential: {
                    version: 2,
                    secretHash: 'hash-blocked',
                    issuedAt: new Date(),
                    lastAcceptedAt: null,
                },
            });

            await EdgeConfiguration.create([
                {
                    edgeId: activeEdge._id,
                    revision: 1,
                    payloadFingerprint: 'fp-active',
                    payload: 'runtime:\n  edgeId: active\n',
                    requestedBy: requesterId,
                    idempotencyKey: 'idem-active-1',
                    lifecycleState: 'applied',
                },
                {
                    edgeId: blockedEdge._id,
                    revision: 1,
                    payloadFingerprint: 'fp-blocked',
                    payload: 'runtime:\n  edgeId: blocked\n',
                    requestedBy: requesterId,
                    idempotencyKey: 'idem-blocked-1',
                    lifecycleState: 'applied',
                },
            ]);

            const res = await request(app)
                .get('/api/internal/edge-nodes/vps-1/configs')
                .set('Authorization', `Bearer ${TEST_INFRA_TOKEN}`);

            expect(res.status).toBe(200);
            expect(res.body.configs).toEqual([
                {
                    edgeId: activeEdge._id.toString(),
                    config: 'runtime:\n  edgeId: active\n',
                    pollingEnabled: false,
                },
            ]);

            const activeId = activeEdge._id.toString();
            const blockedId = blockedEdge._id.toString();
            expect(Object.keys(res.body.tokens)).toEqual([activeId]);
            expect(res.body.tokens[blockedId]).toBeUndefined();

            const decoded = jwt.verify(res.body.tokens[activeId], ENV.JWT_SECRET) as {
                edgeId: string;
                tokenType?: string;
                credentialVersion?: number;
                iat?: number;
                exp?: number;
            };
            expect(decoded.edgeId).toBe(activeId);
            expect(decoded.tokenType).toBe('edge_session');
            expect(decoded.credentialVersion).toBe(3);
            expect(decoded.exp! - decoded.iat!).toBeLessThanOrEqual(15 * 60);
        });
    });

    describe('POST /api/internal/edge-nodes/:nodeId/tokens/:edgeId', () => {
        it('enforces infraAuth on token refresh', async () => {
            const edgeId = new mongoose.Types.ObjectId().toString();

            const missingAuth = await request(app).post(`/api/internal/edge-nodes/vps-1/tokens/${edgeId}`);
            expect(missingAuth.status).toBe(401);

            const wrongAuth = await request(app)
                .post(`/api/internal/edge-nodes/vps-1/tokens/${edgeId}`)
                .set('Authorization', 'Bearer wrong-token');
            expect(wrongAuth.status).toBe(403);
        });

        it('issues a fresh short-lived versioned sessionToken for an Active edge', async () => {
            const activeEdge = await EdgeServer.create({
                name: 'Refresh Active Edge',
                lifecycleState: 'Active',
                persistentCredential: {
                    version: 4,
                    secretHash: 'hash-v4',
                    issuedAt: new Date(),
                    lastAcceptedAt: null,
                },
            });

            const res = await request(app)
                .post(`/api/internal/edge-nodes/vps-1/tokens/${activeEdge._id.toString()}`)
                .set('Authorization', `Bearer ${TEST_INFRA_TOKEN}`);

            expect(res.status).toBe(200);
            expect(typeof res.body.sessionToken).toBe('string');

            const decoded = jwt.verify(res.body.sessionToken, ENV.JWT_SECRET) as {
                edgeId: string;
                tokenType?: string;
                credentialVersion?: number;
                iat?: number;
                exp?: number;
            };
            expect(decoded.edgeId).toBe(activeEdge._id.toString());
            expect(decoded.tokenType).toBe('edge_session');
            expect(decoded.credentialVersion).toBe(4);
            expect(decoded.exp! - decoded.iat!).toBeLessThanOrEqual(15 * 60);
        });

        it('returns 403 code blocked for a Blocked edge', async () => {
            const blockedEdge = await EdgeServer.create({
                name: 'Refresh Blocked Edge',
                lifecycleState: 'Blocked',
                persistentCredential: {
                    version: 1,
                    secretHash: 'hash-v1',
                    issuedAt: new Date(),
                    lastAcceptedAt: null,
                },
            });

            const res = await request(app)
                .post(`/api/internal/edge-nodes/vps-1/tokens/${blockedEdge._id.toString()}`)
                .set('Authorization', `Bearer ${TEST_INFRA_TOKEN}`);

            expect(res.status).toBe(403);
            expect(res.body).toEqual({
                error: expect.any(String),
                code: 'blocked',
            });
        });

        it('returns 404 for unknown or invalid edgeId', async () => {
            const missingId = new mongoose.Types.ObjectId().toString();

            const missingRes = await request(app)
                .post(`/api/internal/edge-nodes/vps-1/tokens/${missingId}`)
                .set('Authorization', `Bearer ${TEST_INFRA_TOKEN}`);
            expect(missingRes.status).toBe(404);

            const invalidRes = await request(app)
                .post('/api/internal/edge-nodes/vps-1/tokens/not-a-valid-object-id')
                .set('Authorization', `Bearer ${TEST_INFRA_TOKEN}`);
            expect(invalidRes.status).toBe(404);
        });
    });
});
