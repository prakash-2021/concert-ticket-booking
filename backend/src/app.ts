import cors from 'cors';
import express, { type ErrorRequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { AppError } from './errors.js';
import { bookingsRouter } from './routes/bookings.js';
import { tiersRouter } from './routes/tiers.js';

const handleErrors: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof AppError) {
    res.status(error.status).json({
      error: { code: error.code, message: error.message, details: error.details },
    });
    return;
  }

  if (error instanceof SyntaxError && 'body' in error) {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON.' } });
    return;
  }

  console.error(error);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } });
};

// In memory, so each API instance counts on its own. With several instances
// this would use a shared store such as Redis.
function createBookingRateLimiter() {
  return rateLimit({
    windowMs: 60_000,
    limit: config.bookingRateLimitPerMinute,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => req.header('x-user-id') || ipKeyGenerator(req.ip ?? ''),
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many booking attempts. Please wait a minute and try again.',
        },
      });
    },
  });
}

export function createApp() {
  const app = express();

  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  });

  app.post('/api/bookings', createBookingRateLimiter());
  app.use('/api/tiers', tiersRouter);
  app.use('/api/bookings', bookingsRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } });
  });
  app.use(handleErrors);

  return app;
}
