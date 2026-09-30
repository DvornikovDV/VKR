import { Router, Request, Response, NextFunction } from 'express';
import { infraAuth } from '../../middlewares/infra-auth';
import { EdgeConfig } from '../../models/EdgeConfig';
import { generateEdgeSessionToken } from '../../services/edge-lifecycle.domain';

const router = Router();

router.get('/:nodeId/configs', infraAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { nodeId } = req.params;
        const configs = await EdgeConfig.find({ nodeId }).lean();
        
        const tokens: Record<string, string> = {};
        for (const config of configs) {
            const edgeIdStr = config.edgeId.toString();
            tokens[edgeIdStr] = generateEdgeSessionToken(edgeIdStr);
        }

        res.status(200).json({ configs, tokens });
    } catch (err) {
        next(err);
    }
});

export default router;
