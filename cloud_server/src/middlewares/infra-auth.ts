import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import { ENV } from '../config/env';

export class UnauthorizedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UnauthorizedError';
    }
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
    const providedBuf = Buffer.from(provided, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (providedBuf.length !== expectedBuf.length) {
        return false;
    }
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function infraAuth(req: Request, res: Response, next: NextFunction): void {
    const authHeader = req.header('Authorization');
    
    if (!ENV.INFRA_TOKEN) {
        res.status(500).json({ error: 'Server is not configured with an INFRA_TOKEN' });
        return;
    }

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Missing or invalid Authorization header' });
        return;
    }

    const token = authHeader.slice('Bearer '.length);

    if (!constantTimeTokenMatch(token, ENV.INFRA_TOKEN)) {
        res.status(403).json({ error: 'Forbidden: Invalid INFRA_TOKEN' });
        return;
    }

    next();
}
