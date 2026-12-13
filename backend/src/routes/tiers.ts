import { Router } from 'express';
import { z } from 'zod';
import { ValidationError } from '../errors.js';
import { listAvailableTickets, listTiers } from '../services/tierService.js';

export const tiersRouter = Router();

const pageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

tiersRouter.get('/', async (_req, res) => {
  res.json({ tiers: await listTiers() });
});

tiersRouter.get('/:code/tickets', async (req, res) => {
  const page = pageSchema.safeParse(req.query);
  if (!page.success) {
    throw new ValidationError('limit must be 1-1000 and offset must be 0 or more.');
  }
  res.json(await listAvailableTickets(req.params.code, page.data.limit, page.data.offset));
});
