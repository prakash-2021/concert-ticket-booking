import { Router } from 'express';
import { listTiers } from '../services/tierService.js';

export const tiersRouter = Router();

tiersRouter.get('/', async (_req, res) => {
  res.json({ tiers: await listTiers() });
});
