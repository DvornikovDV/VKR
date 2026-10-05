import { Router, Request, Response, NextFunction } from 'express';
import { infraAuth } from '../../middlewares/infra-auth';
import { EdgeConfiguration } from '../../models/EdgeConfiguration';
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

        const configs = activeConfigs.map(c => ({
            edgeId: c.edgeId.toString(),
            config: c.payload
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
