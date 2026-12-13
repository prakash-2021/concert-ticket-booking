import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Tests share one database, so run files one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
    env: {
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? 'postgres://ticketing:ticketing@localhost:5433/ticketing_test',
      PAYMENT_LATENCY_MS: '5',
      PAYMENT_FAILURE_RATE: '0',
      DB_POOL_SIZE: '20',
      BOOKING_RATE_LIMIT_PER_MINUTE: '1000',
    },
  },
});
