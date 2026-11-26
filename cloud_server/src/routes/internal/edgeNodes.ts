import { Router, Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { ENV } from '../../config/env';
import { infraAuth } from '../../middlewares/infra-auth';
import { EdgeConfiguration } from '../../models/EdgeConfiguration';
import { EdgeServer } from '../../models/EdgeServer';
import { generateEdgeSessionToken } from '../../services/edge-lifecycle.domain';

const router = Router();

router.get('/:nodeId/configs', infraAuth, async (_req: Request, res: Response, next: NextFunction) => {
    try {
        // We fetch configs for all edge nodes in this centralized supervisor model
        const activeConfigs = await EdgeConfiguration.aggregate([
            { $match: { lifecycleState: 'applied' } },
            { $sort: { revision: -1 } },
            { $group: { _id: '$edgeId', doc: { $first: '$$ROOT' } } },
            { $replaceRoot: { newRoot: '$doc' } }
        ]);

        const edgeServers = await EdgeServer.find({
            _id: { $in: activeConfigs.map(c => c.edgeId) },
            lifecycleState: 'Active',
        })
            .select('_id pollingEnabled persistentCredential.version')
            .lean<Array<{
                _id: { toString(): string };
                pollingEnabled?: boolean;
                persistentCredential?: { version?: number } | null;
            }>>()
            .exec();
        const activeEdgeById = new Map(
            edgeServers.map(edge => [edge._id.toString(), edge]),
        );

        const configs = activeConfigs
            .filter(c => activeEdgeById.has(c.edgeId.toString()))
            .map(c => {
                const edgeId = c.edgeId.toString();
                const edge = activeEdgeById.get(edgeId)!;
                return {
                    edgeId,
                    config: c.payload,
                    pollingEnabled: edge.pollingEnabled !== false,
                };
            });

        const tokenTtl = ENV.EDGE_SESSION_TOKEN_TTL ?? '15m';
        const tokens: Record<string, string> = {};
        for (const config of configs) {
            const edge = activeEdgeById.get(config.edgeId)!;
            tokens[config.edgeId] = generateEdgeSessionToken(
                config.edgeId,
                tokenTtl,
                edge.persistentCredential?.version,
            );
        }

        res.status(200).json({ configs, tokens });
    } catch (err) {
        next(err);
    }
});

router.post('/:nodeId/tokens/:edgeId', infraAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { edgeId } = req.params;
        if (!mongoose.isValidObjectId(edgeId)) {
            res.status(404).json({ error: 'Edge server not found' });
            return;
        }

        const edge = await EdgeServer.findById(edgeId)
            .select('_id lifecycleState persistentCredential.version')
            .lean<{
                _id: { toString(): string };
                lifecycleState: 'Active' | 'Blocked';
                persistentCredential?: { version?: number } | null;
            } | null>()
            .exec();

        if (!edge) {
            res.status(404).json({ error: 'Edge server not found' });
            return;
        }

        if (edge.lifecycleState !== 'Active') {
            res.status(403).json({ error: 'Edge server is blocked', code: 'blocked' });
            return;
        }

        const tokenTtl = ENV.EDGE_SESSION_TOKEN_TTL ?? '15m';
        const sessionToken = generateEdgeSessionToken(
            edge._id.toString(),
            tokenTtl,
            edge.persistentCredential?.version,
        );

        res.status(200).json({ sessionToken });
    } catch (err) {
        next(err);
    }
});

export default router;
