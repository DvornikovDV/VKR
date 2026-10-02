import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app';
import { connectDatabase, disconnectDatabase } from '../../src/database/mongoose';
import { EdgeServer } from '../../src/models/EdgeServer';
import { EdgeConfig } from '../../src/models/EdgeConfig';
import { EdgeConfiguration } from '../../src/models/EdgeConfiguration';
import { DiagramBindings } from '../../src/models/DiagramBindings';
import { User } from '../../src/models/User';
import { AuthService } from '../../src/services/auth.service';

describe('Admin edge delete REST contract', () => {
    let adminToken = '';
    let adminId = '';

    beforeAll(async () => {
        await connectDatabase();
    });

    afterAll(async () => {
        await EdgeServer.deleteMany({});
        await EdgeConfig.deleteMany({});
        await EdgeConfiguration.deleteMany({});
        await DiagramBindings.deleteMany({});
        await User.deleteMany({});
        await disconnectDatabase();
    });

    beforeEach(async () => {
        await EdgeServer.deleteMany({});
        await EdgeConfig.deleteMany({});
        await EdgeConfiguration.deleteMany({});
        await DiagramBindings.deleteMany({});
        await User.deleteMany({});

        const adminAuth = await AuthService.register(
            'admin_edge_delete@test.com',
            'password1234',
        );
        await User.findByIdAndUpdate(adminAuth.user._id, {
            role: 'ADMIN',
            subscriptionTier: 'PRO',
        }).exec();

        const adminLogin = await AuthService.login(
            'admin_edge_delete@test.com',
            'password1234',
        );
        adminToken = adminLogin.token;
        adminId = adminAuth.user._id.toString();

        // mock fetch for supervisor
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ status: 'success' }),
        });
    });

    it('proves delete endpoint cascade deletes all related models and stops supervisor', async () => {
        // Create an edge server
        const registerResponse = await request(app)
            .post('/api/edge-servers')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ name: 'Delete Edge' });

        expect(registerResponse.status).toBe(201);
        const edgeId = registerResponse.body.data.edge._id;

        // Insert some related records manually
        await EdgeConfig.create({ nodeId: 'n1', edgeId, config: {} });
        await EdgeConfiguration.create({
            edgeId,
            revision: 1,
            payloadFingerprint: 'abc',
            payload: 'abc',
            requestedBy: adminId,
            idempotencyKey: 'k1',
            lifecycleState: 'stored',
        });
        await DiagramBindings.create({
            diagramId: adminId, // dummy
            edgeServerId: edgeId,
            ownerId: adminId,
            widgetBindings: [],
            commandBindings: [],
        });

        // Ensure records exist
        expect(await EdgeServer.countDocuments({ _id: edgeId })).toBe(1);
        expect(await EdgeConfig.countDocuments({ edgeId })).toBe(1);
        expect(await EdgeConfiguration.countDocuments({ edgeId })).toBe(1);
        expect(await DiagramBindings.countDocuments({ edgeServerId: edgeId })).toBe(1);

        // Delete the edge server
        const deleteResponse = await request(app)
            .delete(`/api/admin/edge-servers/${edgeId}`)
            .set('Authorization', `Bearer ${adminToken}`);

        expect(deleteResponse.status).toBe(200);

        // Ensure records are deleted
        expect(await EdgeServer.countDocuments({ _id: edgeId })).toBe(0);
        expect(await EdgeConfig.countDocuments({ edgeId })).toBe(0);
        expect(await EdgeConfiguration.countDocuments({ edgeId })).toBe(0);
        expect(await DiagramBindings.countDocuments({ edgeServerId: edgeId })).toBe(0);

        // Verify supervisor was called
        expect(global.fetch).toHaveBeenCalledTimes(1);
        const [url, options] = vi.mocked(global.fetch).mock.calls[0];
        expect(url).toContain(`/api/internal/supervisor/stop/${edgeId}`);
        expect(options?.method).toBe('DELETE');
    });

    it('proves delete proceeds even if supervisor is offline', async () => {
        // Mock fetch to simulate offline supervisor
        global.fetch = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));

        const registerResponse = await request(app)
            .post('/api/edge-servers')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ name: 'Delete Offline Edge' });

        expect(registerResponse.status).toBe(201);
        const edgeId = registerResponse.body.data.edge._id;

        // Delete the edge server
        const deleteResponse = await request(app)
            .delete(`/api/admin/edge-servers/${edgeId}`)
            .set('Authorization', `Bearer ${adminToken}`);

        expect(deleteResponse.status).toBe(200);
        expect(await EdgeServer.countDocuments({ _id: edgeId })).toBe(0);
    });
});
