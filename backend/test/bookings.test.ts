import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { pool } from '../src/db/pool.js';
import { resetDatabase } from '../src/db/setup.js';
import { expireAbandonedBookings } from '../src/services/bookingService.js';

const app = createApp();

const testTiers = [
  { code: 'VIP', name: 'VIP', priceCents: 100_00, capacity: 20 },
  { code: 'FRONT_ROW', name: 'Front Row', priceCents: 50_00, capacity: 30 },
  { code: 'GA', name: 'General Admission', priceCents: 10_00, capacity: 50 },
];

function book(
  items: { tierCode: string; quantity: number }[],
  options: { userId?: string; idempotencyKey?: string; simulatePaymentFailure?: boolean } = {},
) {
  return request(app)
    .post('/api/bookings')
    .set('X-User-Id', options.userId ?? `user-${randomUUID()}`)
    .set('Idempotency-Key', options.idempotencyKey ?? randomUUID())
    .send({ items, simulatePaymentFailure: options.simulatePaymentFailure });
}

async function availability(): Promise<Record<string, number>> {
  const res = await request(app).get('/api/tiers').expect(200);
  return Object.fromEntries(res.body.tiers.map((t: { code: string; available: number }) => [t.code, t.available]));
}

async function soldTicketCounts(): Promise<{ sold: number; distinctBookings: number }> {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS sold, count(DISTINCT booking_id)::int AS "distinctBookings"
     FROM tickets WHERE status = 'sold'`,
  );
  return rows[0];
}

beforeEach(async () => {
  await resetDatabase(testTiers);
});

afterAll(async () => {
  await pool.end();
});

describe('booking', () => {
  it('books tickets and returns them with the total price', async () => {
    const res = await book([
      { tierCode: 'VIP', quantity: 2 },
      { tierCode: 'GA', quantity: 3 },
    ]).expect(201);

    expect(res.body.booking.status).toBe('confirmed');
    expect(res.body.booking.totalCents).toBe(2 * 100_00 + 3 * 10_00);
    expect(res.body.booking.tickets).toHaveLength(5);
    expect(await availability()).toEqual({ VIP: 18, FRONT_ROW: 30, GA: 47 });
  });

  it('rejects the whole order if any tier does not have enough tickets', async () => {
    const res = await book([
      { tierCode: 'GA', quantity: 2 },
      { tierCode: 'VIP', quantity: 10 },
    ]);
    expect(res.status).toBe(201);

    const second = await book([
      { tierCode: 'GA', quantity: 2 },
      { tierCode: 'VIP', quantity: 10 },
    ]);
    expect(second.status).toBe(201);

    const third = await book([
      { tierCode: 'GA', quantity: 2 },
      { tierCode: 'VIP', quantity: 1 },
    ]);
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe('SOLD_OUT');
    expect((await availability()).GA).toBe(46);
  });

  it('releases held tickets when payment fails', async () => {
    const res = await book([{ tierCode: 'VIP', quantity: 4 }], { simulatePaymentFailure: true }).expect(201);

    expect(res.body.booking.status).toBe('failed');
    expect(res.body.booking.failureReason).toMatch(/declined/);
    expect(res.body.booking.tickets).toEqual([]);
    expect((await availability()).VIP).toBe(20);
  });

  it('validates the request', async () => {
    await book([{ tierCode: 'BALCONY', quantity: 1 }]).expect(400);
    await book([{ tierCode: 'VIP', quantity: 0 }]).expect(400);
    await book([{ tierCode: 'VIP', quantity: 11 }]).expect(400);
    await request(app)
      .post('/api/bookings')
      .set('X-User-Id', 'someone')
      .send({ items: [{ tierCode: 'VIP', quantity: 1 }] })
      .expect(400);
  });

  it('lists bookings for the calling user only', async () => {
    await book([{ tierCode: 'GA', quantity: 1 }], { userId: 'alice' });
    await book([{ tierCode: 'GA', quantity: 1 }], { userId: 'alice' });
    await book([{ tierCode: 'GA', quantity: 1 }], { userId: 'bob' });

    const res = await request(app).get('/api/bookings').set('X-User-Id', 'alice').expect(200);
    expect(res.body.bookings).toHaveLength(2);
  });

  it('lets a new buyer take tickets whose hold has expired', async () => {
    const stale = await pool.query<{ id: string }>(
      `INSERT INTO bookings (user_id, idempotency_key, status, total_cents)
       VALUES ('abandoned', 'k1', 'pending', 2000000) RETURNING id`,
    );
    await pool.query(
      `UPDATE tickets SET status = 'held', booking_id = $1, held_until = now() - interval '1 second'
       WHERE tier_code = 'VIP'`,
      [stale.rows[0].id],
    );

    expect((await availability()).VIP).toBe(20);

    const res = await book([{ tierCode: 'VIP', quantity: 10 }]).expect(201);
    expect(res.body.booking.status).toBe('confirmed');
    expect(res.body.booking.tickets).toHaveLength(10);
    expect((await availability()).VIP).toBe(10);
  });
});

describe('idempotency', () => {
  it('returns the original booking when a request is retried', async () => {
    const key = randomUUID();
    const first = await book([{ tierCode: 'VIP', quantity: 2 }], { userId: 'alice', idempotencyKey: key }).expect(201);
    const retry = await book([{ tierCode: 'VIP', quantity: 2 }], { userId: 'alice', idempotencyKey: key }).expect(200);

    expect(retry.body.booking.id).toBe(first.body.booking.id);
    expect((await availability()).VIP).toBe(18);
  });

  it('creates only one booking when the same request arrives concurrently', async () => {
    const key = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        book([{ tierCode: 'VIP', quantity: 2 }], { userId: 'alice', idempotencyKey: key }),
      ),
    );

    const ids = new Set(responses.map((res) => res.body.booking.id));
    expect(ids.size).toBe(1);
    expect((await availability()).VIP).toBe(18);
  });
});

describe('concurrency', () => {
  it('never sells more tickets than exist when many buyers race for the last ones', async () => {
    const attempts = 100;
    const responses = await Promise.all(
      Array.from({ length: attempts }, () => book([{ tierCode: 'VIP', quantity: 1 }])),
    );

    const confirmed = responses.filter((res) => res.body.booking?.status === 'confirmed');
    const soldOut = responses.filter((res) => res.status === 409);

    expect(confirmed).toHaveLength(20);
    expect(soldOut).toHaveLength(attempts - 20);

    const labels = confirmed.flatMap((res) => res.body.booking.tickets);
    expect(new Set(labels).size).toBe(20);
    expect(await soldTicketCounts()).toEqual({ sold: 20, distinctBookings: 20 });
  });

  it('keeps every ticket on exactly one booking with mixed multi-tier orders', async () => {
    const orders = Array.from({ length: 60 }, (_, i) => [
      { tierCode: 'FRONT_ROW', quantity: (i % 3) + 1 },
      { tierCode: 'GA', quantity: (i % 4) + 1 },
    ]);

    const responses = await Promise.all(orders.map((items) => book(items)));
    const confirmed = responses.filter((res) => res.body.booking?.status === 'confirmed');

    const labels = confirmed.flatMap((res) => res.body.booking.tickets as string[]);
    expect(new Set(labels).size).toBe(labels.length);

    const left = await availability();
    const sold = await soldTicketCounts();
    expect(sold.sold).toBe(labels.length);
    expect(30 - left.FRONT_ROW + (50 - left.GA)).toBe(labels.length);
    expect(left.FRONT_ROW).toBeGreaterThanOrEqual(0);
    expect(left.GA).toBeGreaterThanOrEqual(0);
  });
});

describe('available tickets', () => {
  it('lists the individual tickets that are still for sale', async () => {
    const before = await request(app).get('/api/tiers/VIP/tickets').expect(200);
    expect(before.body.total).toBe(20);
    expect(before.body.tickets).toHaveLength(20);

    const booked = await book([{ tierCode: 'VIP', quantity: 3 }]).expect(201);
    const after = await request(app).get('/api/tiers/VIP/tickets').expect(200);

    expect(after.body.total).toBe(17);
    const labels = after.body.tickets.map((t: { label: string }) => t.label);
    for (const sold of booked.body.booking.tickets) {
      expect(labels).not.toContain(sold);
    }
  });

  it('pages through tickets', async () => {
    const page = await request(app).get('/api/tiers/GA/tickets?limit=10&offset=45').expect(200);
    expect(page.body.total).toBe(50);
    expect(page.body.tickets).toHaveLength(5);
  });

  it('returns 404 for an unknown tier', async () => {
    await request(app).get('/api/tiers/BALCONY/tickets').expect(404);
  });
});

describe('idempotency key reuse', () => {
  it('rejects the same key with a different order', async () => {
    const key = randomUUID();
    await book([{ tierCode: 'VIP', quantity: 1 }], { userId: 'alice', idempotencyKey: key }).expect(201);

    const reused = await book([{ tierCode: 'VIP', quantity: 5 }], { userId: 'alice', idempotencyKey: key });
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await availability()).VIP).toBe(19);
  });
});

describe('per-user purchase limit', () => {
  it('counts tickets across all of a user\'s orders', async () => {
    await book([{ tierCode: 'VIP', quantity: 8 }], { userId: 'alice' }).expect(201);

    const tooMany = await book([{ tierCode: 'VIP', quantity: 3 }], { userId: 'alice' });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error.code).toBe('PURCHASE_LIMIT');

    await book([{ tierCode: 'VIP', quantity: 2 }], { userId: 'alice' }).expect(201);
    await book([{ tierCode: 'VIP', quantity: 3 }], { userId: 'bob' }).expect(201);
  });

  it('holds when one user sends several orders at the same moment', async () => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => book([{ tierCode: 'VIP', quantity: 3 }], { userId: 'alice' })),
    );

    const confirmed = responses.filter((res) => res.body.booking?.status === 'confirmed');
    const limited = responses.filter((res) => res.body.error?.code === 'PURCHASE_LIMIT');
    expect(confirmed).toHaveLength(3);
    expect(limited).toHaveLength(2);
    expect((await availability()).VIP).toBe(20 - 9);
  });

  it('does not count failed bookings', async () => {
    await book([{ tierCode: 'VIP', quantity: 10 }], { userId: 'alice', simulatePaymentFailure: true }).expect(201);
    const retry = await book([{ tierCode: 'VIP', quantity: 10 }], { userId: 'alice' }).expect(201);
    expect(retry.body.booking.status).toBe('confirmed');
  });
});

describe('abandoned checkouts', () => {
  async function pendingBooking(userId: string, ageSeconds: number, tickets: number) {
    const booking = await pool.query<{ id: string }>(
      `INSERT INTO bookings (user_id, idempotency_key, status, total_cents, created_at)
       VALUES ($1, $2, 'pending', 0, now() - make_interval(secs => $3)) RETURNING id`,
      [userId, randomUUID(), ageSeconds],
    );
    await pool.query(
      `UPDATE tickets
       SET status = 'held', booking_id = $1, held_until = now() + make_interval(secs => $3)
       WHERE id IN (SELECT id FROM tickets WHERE status = 'available' AND tier_code = 'VIP' ORDER BY id LIMIT $2)`,
      [booking.rows[0].id, tickets, config.holdTtlSeconds - ageSeconds],
    );
    return booking.rows[0].id;
  }

  async function statusOf(bookingId: string) {
    const { rows } = await pool.query('SELECT status FROM bookings WHERE id = $1', [bookingId]);
    return rows[0].status;
  }

  it('marks old pending bookings as failed and releases their tickets', async () => {
    const abandoned = await pendingBooking('gone', config.holdTtlSeconds + 60, 4);
    const inProgress = await pendingBooking('paying', 5, 2);

    expect(await expireAbandonedBookings()).toBe(1);

    expect(await statusOf(abandoned)).toBe('failed');
    expect(await statusOf(inProgress)).toBe('pending');
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM tickets WHERE status = 'available' AND tier_code = 'VIP'`);
    expect(rows[0].n).toBe(18);
  });
});

describe('rate limiting', () => {
  it('limits booking attempts per user', async () => {
    const original = config.bookingRateLimitPerMinute;
    config.bookingRateLimitPerMinute = 3;
    const limitedApp = createApp();
    config.bookingRateLimitPerMinute = original;

    const attempt = (userId: string) =>
      request(limitedApp)
        .post('/api/bookings')
        .set('X-User-Id', userId)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ tierCode: 'GA', quantity: 1 }] });

    for (let i = 0; i < 3; i++) await attempt('eager').expect(201);
    const blocked = await attempt('eager');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');

    await attempt('someone-else').expect(201);
  });
});
