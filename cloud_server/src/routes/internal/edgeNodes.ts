import { Router, Request, Response, NextFunction } from 'express';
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
        })
            .select('_id pollingEnabled')
            .lean<Array<{ _id: { toString(): string }; pollingEnabled?: boolean }>>()
            .exec();
        const pollingByEdgeId = new Map(
            edgeServers.map(edge => [edge._id.toString(), edge.pollingEnabled !== false]),
        );

        const configs = activeConfigs.map(c => ({
            edgeId: c.edgeId.toString(),
            config: c.payload,
            pollingEnabled: pollingByEdgeId.get(c.edgeId.toString()) ?? true,
        }));
        
        const tokens: Record<string, string> = {};
        for (const config of configs) {
            tokens[config.edgeId] = generateEdgeSessionToken(config.edgeId, '30d');
        }

        res.status(200).json({ configs, tokens });
    } catch (err) {
        next(err);
    }
});

export default router;
