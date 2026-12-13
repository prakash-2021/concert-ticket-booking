/**
 * Shows double-booking happening, and then not happening.
 *
 *   npm run demo:race
 *
 * 50 buyers try to buy 10 VIP tickets at the same moment, twice:
 *   1. with a naive "read, then write" approach (no locking) - tickets get double-booked
 *   2. with this app's real booking code                     - every ticket has one owner
 * Then the same request is sent 10 times at once, like a frantic double click.
 *
 * It wipes and re-seeds the database it runs against, so it uses the test
 * database by default. Set DEMO_DATABASE_URL to use another one.
 */
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

process.env.DATABASE_URL =
  process.env.DEMO_DATABASE_URL ?? 'postgres://ticketing:ticketing@localhost:5433/ticketing_test';
process.env.PAYMENT_LATENCY_MS ??= '20';

// Imported after the env is set, because config is read on import.
const { pool } = await import('../src/db/pool.js');
const { resetDatabase } = await import('../src/db/setup.js');
const { createBooking } = await import('../src/services/bookingService.js');
const { SoldOutError } = await import('../src/errors.js');

const BUYERS = 50;
const TICKETS = 10;

async function freshDatabase() {
  await resetDatabase([{ code: 'VIP', name: 'VIP', priceCents: 100_00, capacity: TICKETS }]);
}

async function soldTickets(): Promise<number> {
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM tickets WHERE status = 'sold'`);
  return rows[0].n;
}

function row(label: string, value: number | string) {
  console.log(`  ${label.padEnd(38)} ${value}`);
}

// --- 1. Naive: check a ticket is free, then take it, with nothing stopping
//        another buyer from doing the same thing in between.

async function naiveBuyer(buyer: number): Promise<number | null> {
  const booking = await pool.query<{ id: string }>(
    `INSERT INTO bookings (user_id, idempotency_key, status, total_cents)
     VALUES ($1, $2, 'confirmed', 10000) RETURNING id`,
    [`naive-buyer-${buyer}`, randomUUID()],
  );

  const free = await pool.query<{ id: string }>(
    `SELECT id FROM tickets WHERE status = 'available' ORDER BY id LIMIT 1`,
  );
  if (free.rowCount === 0) return null;

  // Real code always does some work here (pricing, payment, ...). Meanwhile
  // other buyers read the same "free" ticket.
  await sleep(10);

  await pool.query(`UPDATE tickets SET status = 'sold', booking_id = $1 WHERE id = $2`, [
    booking.rows[0].id,
    free.rows[0].id,
  ]);
  return Number(free.rows[0].id);
}

async function naiveRace() {
  await freshDatabase();
  const results = await Promise.all(Array.from({ length: BUYERS }, (_, i) => naiveBuyer(i)));

  const promised = results.filter((ticket) => ticket !== null);
  const distinct = new Set(promised).size;

  console.log('\n1) Without locking (read, then write)');
  row('Buyers told "you got a ticket":', promised.length);
  row('Different tickets handed out:', distinct);
  row('Buyers sharing a ticket with someone:', promised.length - distinct);
  console.log(promised.length > distinct ? '  ✗ DOUBLE-BOOKED' : '  (no collision this run, try again)');
}

// --- 2. This app: createBooking() claims tickets with FOR UPDATE SKIP LOCKED.

async function safeRace() {
  await freshDatabase();
  const results = await Promise.all(
    Array.from({ length: BUYERS }, (_, i) =>
      createBooking({
        userId: `buyer-${i}`,
        idempotencyKey: randomUUID(),
        items: [{ tierCode: 'VIP', quantity: 1 }],
      }).catch((error) => {
        if (error instanceof SoldOutError) return 'sold out' as const;
        throw error;
      }),
    ),
  );

  const confirmed = results.filter((r) => r !== 'sold out').map((r) => r.booking);
  const tickets = confirmed.flatMap((booking) => booking.tickets);

  console.log('\n2) With row locks (this app)');
  row('Confirmed bookings:', confirmed.length);
  row('Told "sold out":', results.length - confirmed.length);
  row('Different tickets handed out:', new Set(tickets).size);
  row('Tickets marked sold in the database:', await soldTickets());
  row('Buyers sharing a ticket with someone:', tickets.length - new Set(tickets).size);
  console.log(new Set(tickets).size === tickets.length ? '  ✓ no double-booking' : '  ✗ BUG');
}

// --- 3. One buyer, same request sent 10 times at once.

async function duplicateRequests() {
  await freshDatabase();
  const idempotencyKey = randomUUID();
  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      createBooking({ userId: 'alice', idempotencyKey, items: [{ tierCode: 'VIP', quantity: 2 }] }),
    ),
  );

  const bookingIds = new Set(results.map((r) => r.booking.id));

  console.log('\n3) Same request sent 10 times at once (double click, retries)');
  row('Requests:', results.length);
  row('Bookings created:', bookingIds.size);
  row('Tickets sold:', await soldTickets());
  console.log(bookingIds.size === 1 ? '  ✓ booked once' : '  ✗ BUG');
}

console.log(`${BUYERS} buyers, ${TICKETS} VIP tickets, everyone clicks "buy" at the same moment.`);
await naiveRace();
await safeRace();
await duplicateRequests();
console.log();
await pool.end();
