import { Router, Request, Response, NextFunction } from 'express';
import { infraAuth } from '../../middlewares/infra-auth';

const router = Router();

// T009 will implement the actual logic
router.get('/:nodeId/configs', infraAuth, (req: Request, res: Response, next: NextFunction) => {
    res.status(200).json({ configs: [], tokens: {} });
});

export default router;
