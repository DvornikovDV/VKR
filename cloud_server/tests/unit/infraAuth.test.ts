import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Request, Response, NextFunction } from 'express';
import { infraAuth } from '../../src/middlewares/infra-auth';
import { ENV } from '../../src/config/env';

vi.mock('../../src/config/env', () => ({
    ENV: {
        INFRA_TOKEN: 'valid-test-token'
    }
}));

describe('infraAuth Middleware', () => {
    let req: Partial<Request>;
    let res: Partial<Response>;
    let next: NextFunction;

    beforeEach(() => {
        req = {
            header: vi.fn()
        };
        res = {
            status: vi.fn().mockReturnThis(),
            json: vi.fn()
        };
        next = vi.fn();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('should reject requests without Authorization header', () => {
        (req.header as any).mockReturnValue(undefined);

        infraAuth(req as Request, res as Response, next);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({ error: 'Missing or invalid Authorization header' });
        expect(next).not.toHaveBeenCalled();
    });

    it('should reject requests with invalid token of matching or different length', () => {
        for (const candidate of ['short', 'invalid-token', 'much-longer-invalid-token-value']) {
            const localNext = vi.fn();
            const localRes = {
                status: vi.fn().mockReturnThis(),
                json: vi.fn(),
            };
            (req.header as any).mockReturnValue(`Bearer ${candidate}`);

            infraAuth(req as Request, localRes as unknown as Response, localNext);

            expect(localRes.status).toHaveBeenCalledWith(403);
            expect(localRes.json).toHaveBeenCalledWith({ error: 'Forbidden: Invalid INFRA_TOKEN' });
            expect(localNext).not.toHaveBeenCalled();
        }
    });

    it('should call next() for valid token', () => {
        (req.header as any).mockReturnValue('Bearer valid-test-token');

        infraAuth(req as Request, res as Response, next);

        expect(next).toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalled();
    });

    it('should reject if server INFRA_TOKEN is not configured', () => {
        // Temporarily unset INFRA_TOKEN
        const originalToken = ENV.INFRA_TOKEN;
        (ENV as any).INFRA_TOKEN = undefined;

        (req.header as any).mockReturnValue('Bearer valid-test-token');

        infraAuth(req as Request, res as Response, next);

        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({ error: 'Server is not configured with an INFRA_TOKEN' });
        expect(next).not.toHaveBeenCalled();

        // Restore
        (ENV as any).INFRA_TOKEN = originalToken;
    });
});
