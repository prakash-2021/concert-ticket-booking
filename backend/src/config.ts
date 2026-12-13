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
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://ticketing:ticketing@localhost:5432/ticketing',
  dbPoolSize: numberFromEnv('DB_POOL_SIZE', 20),
  holdTtlSeconds: numberFromEnv('HOLD_TTL_SECONDS', 300),
  paymentLatencyMs: numberFromEnv('PAYMENT_LATENCY_MS', 150),
  paymentFailureRate: numberFromEnv('PAYMENT_FAILURE_RATE', 0),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
};
