function numberFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;

  const value = Number(raw);
  if (Number.isNaN(value)) {
    throw new Error(`Environment variable ${name} must be a number, got "${raw}"`);
  }
  return value;
}

export const config = {
  port: numberFromEnv('PORT', 4000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://ticketing:ticketing@localhost:5433/ticketing',
  dbPoolSize: numberFromEnv('DB_POOL_SIZE', 20),
  holdTtlSeconds: numberFromEnv('HOLD_TTL_SECONDS', 300),
  expirySweepSeconds: numberFromEnv('EXPIRY_SWEEP_SECONDS', 60),
  maxTicketsPerUserPerTier: numberFromEnv('MAX_TICKETS_PER_USER_PER_TIER', 10),
  bookingRateLimitPerMinute: numberFromEnv('BOOKING_RATE_LIMIT_PER_MINUTE', 30),
  paymentLatencyMs: numberFromEnv('PAYMENT_LATENCY_MS', 150),
  paymentFailureRate: numberFromEnv('PAYMENT_FAILURE_RATE', 0),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
};
