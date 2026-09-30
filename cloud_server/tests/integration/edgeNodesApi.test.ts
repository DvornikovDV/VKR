import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import { app } from '../../src/app';
import { connectDatabase, disconnectDatabase } from '../../src/database/mongoose';
import { EdgeConfig } from '../../src/models/EdgeConfig';
import { EdgeServer } from '../../src/models/EdgeServer';
import { ENV } from '../../src/config/env';
import jwt from 'jsonwebtoken';

describe('Edge Nodes Internal API', () => {
    let originalToken: string | undefined;

    beforeAll(async () => {
        await connectDatabase();
        originalToken = ENV.INFRA_TOKEN;
        (ENV as any).INFRA_TOKEN = 'test-infra-token';
    });

    afterAll(async () => {
        (ENV as any).INFRA_TOKEN = originalToken;
        await disconnectDatabase();
    });

    afterEach(async () => {
        await EdgeConfig.deleteMany({});
        await EdgeServer.deleteMany({});
    });

    it('returns 401 if missing auth header', async () => {
        const response = await request(app).get('/api/internal/edge-nodes/node-1/configs');
        expect(response.status).toBe(401);
    });

    it('returns 403 if invalid INFRA_TOKEN', async () => {
        const response = await request(app)
            .get('/api/internal/edge-nodes/node-1/configs')
            .set('Authorization', 'Bearer wrong-token');
        expect(response.status).toBe(403);
    });

    it('returns configurations and short-lived session tokens for the node', async () => {
        const edge1 = await EdgeServer.create({ name: 'Edge 1' });
        const edge2 = await EdgeServer.create({ name: 'Edge 2' });

        await EdgeConfig.create({
            nodeId: 'node-1',
            edgeId: edge1._id,
            config: { some: 'value1' },
        });

        await EdgeConfig.create({
            nodeId: 'node-1',
            edgeId: edge2._id,
            config: { some: 'value2' },
        });

        const edge3 = await EdgeServer.create({ name: 'Edge 3' });
        await EdgeConfig.create({
            nodeId: 'node-2',
            edgeId: edge3._id,
            config: { some: 'value3' },
        });

        const response = await request(app)
            .get('/api/internal/edge-nodes/node-1/configs')
            .set('Authorization', 'Bearer test-infra-token');

        expect(response.status).toBe(200);
        const { configs, tokens } = response.body;

        expect(configs).toHaveLength(2);
        const edgeIds = configs.map((c: any) => c.edgeId.toString());
        expect(edgeIds).toContain(edge1._id.toString());
        expect(edgeIds).toContain(edge2._id.toString());
        expect(edgeIds).not.toContain(edge3._id.toString());

        expect(Object.keys(tokens)).toHaveLength(2);
        expect(tokens[edge1._id.toString()]).toBeDefined();
        expect(tokens[edge2._id.toString()]).toBeDefined();

        const decoded1 = jwt.decode(tokens[edge1._id.toString()]) as any;
        expect(decoded1.edgeId).toBe(edge1._id.toString());

        const decoded2 = jwt.decode(tokens[edge2._id.toString()]) as any;
        expect(decoded2.edgeId).toBe(edge2._id.toString());
    });
});
