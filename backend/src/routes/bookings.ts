import { Router, type Request } from 'express';
import { z } from 'zod';
import { ValidationError } from '../errors.js';
import { createBooking, getBooking, listBookingsForUser } from '../services/bookingService.js';

export const bookingsRouter = Router();

const MAX_TICKETS_PER_TIER = 10;

const createBookingSchema = z.object({
  items: z
    .array(
      z.object({
        tierCode: z.string().min(1),
        quantity: z.number().int().min(0).max(MAX_TICKETS_PER_TIER),
      }),
    )
    .min(1),
  simulatePaymentFailure: z.boolean().optional(),
});

const uuidSchema = z.string().uuid();

// Auth is out of scope, so the caller identifies itself with a header.
function requireUserId(req: Request): string {
  const userId = req.header('x-user-id')?.trim();
  if (!userId) throw new ValidationError('Missing X-User-Id header.');
  return userId;
}

function requireIdempotencyKey(req: Request): string {
  const key = req.header('idempotency-key')?.trim();
  if (!key || key.length > 100) {
    throw new ValidationError('An Idempotency-Key header (max 100 characters) is required.');
  }
  return key;
}

bookingsRouter.post('/', async (req, res) => {
  const userId = requireUserId(req);
  const idempotencyKey = requireIdempotencyKey(req);

  const parsed = createBookingSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ValidationError('Invalid booking request.', parsed.error.flatten());
  }

  const { booking, replayed } = await createBooking({ userId, idempotencyKey, ...parsed.data });
  res.status(replayed ? 200 : 201).json({ booking });
});

bookingsRouter.get('/', async (req, res) => {
  const userId = requireUserId(req);
  res.json({ bookings: await listBookingsForUser(userId) });
});

bookingsRouter.get('/:id', async (req, res) => {
  const id = uuidSchema.safeParse(req.params.id);
  if (!id.success) throw new ValidationError('Booking id must be a UUID.');
  res.json({ booking: await getBooking(id.data) });
});
