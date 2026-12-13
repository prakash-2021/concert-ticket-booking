import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { pool, withTransaction, type DbClient } from '../db/pool.js';
import {
  IdempotencyKeyReusedError,
  NotFoundError,
  PurchaseLimitError,
  SoldOutError,
  ValidationError,
} from '../errors.js';
import { paymentService } from './paymentService.js';

export type BookingStatus = 'pending' | 'confirmed' | 'failed';

export interface BookingItem {
  tierCode: string;
  tierName: string;
  quantity: number;
  unitPriceCents: number;
}

export interface Booking {
  id: string;
  userId: string;
  status: BookingStatus;
  totalCents: number;
  failureReason: string | null;
  items: BookingItem[];
  tickets: string[];
  createdAt: string;
}

export interface CreateBookingInput {
  userId: string;
  idempotencyKey: string;
  items: { tierCode: string; quantity: number }[];
  simulatePaymentFailure?: boolean;
}

export interface CreateBookingResult {
  booking: Booking;
  /** True when the idempotency key was already used and we returned the earlier booking. */
  replayed: boolean;
}

/**
 * Booking runs in three steps so that no database lock is held while we wait
 * on the payment provider:
 *
 *   1. reserve  - one transaction claims specific ticket rows (status = 'held')
 *   2. charge   - call the payment provider, outside any transaction
 *   3. settle   - one transaction marks the held tickets 'sold', or releases them
 *
 * If the process dies between steps, the hold simply expires and the tickets
 * become bookable again.
 */
export async function createBooking(input: CreateBookingInput): Promise<CreateBookingResult> {
  const items = normaliseItems(input.items);

  const reservation = await reserveTickets(input.userId, input.idempotencyKey, items);
  if (reservation.replayed) {
    return { booking: await getBooking(reservation.bookingId), replayed: true };
  }

  const payment = await paymentService.charge({
    bookingId: reservation.bookingId,
    amountCents: reservation.totalCents,
    forceFailure: input.simulatePaymentFailure,
  });

  if (payment.ok) {
    const confirmed = await confirmBooking(reservation.bookingId, payment.reference);
    if (!confirmed) {
      await paymentService.refund(payment.reference);
      await failBooking(
        reservation.bookingId,
        'Your reservation expired before payment completed. You have not been charged.',
      );
    }
  } else {
    await failBooking(reservation.bookingId, payment.reason);
  }

  return { booking: await getBooking(reservation.bookingId), replayed: false };
}

type Reservation =
  | { replayed: true; bookingId: string }
  | { replayed: false; bookingId: string; totalCents: number };

type OrderItem = { tierCode: string; quantity: number };

async function reserveTickets(
  userId: string,
  idempotencyKey: string,
  items: OrderItem[],
): Promise<Reservation> {
  return withTransaction(async (client) => {
    // One booking at a time per user (other users are not affected). Without
    // this, a user could send several orders at once and each would pass the
    // per-user limit check before any of them had saved its tickets.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [userId]);

    const prices = await loadPrices(client, items.map((item) => item.tierCode));
    const totalCents = items.reduce(
      (sum, item) => sum + item.quantity * prices.get(item.tierCode)!,
      0,
    );
    const requestHash = hashOrder(items);

    // Guard 4: the same request sent twice (double click, retry) books once.
    // (user_id, idempotency_key) is unique. If two requests with the same key
    // race, the second INSERT waits for the first transaction, then sees the
    // conflict and returns the existing booking instead of making a new one.
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO bookings (user_id, idempotency_key, status, total_cents, request_hash)
       VALUES ($1, $2, 'pending', $3, $4)
       ON CONFLICT (user_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [userId, idempotencyKey, totalCents, requestHash],
    );

    if (inserted.rowCount === 0) {
      const existing = await client.query<{ id: string; request_hash: string | null }>(
        'SELECT id, request_hash FROM bookings WHERE user_id = $1 AND idempotency_key = $2',
        [userId, idempotencyKey],
      );
      const original = existing.rows[0];
      if (original.request_hash !== null && original.request_hash !== requestHash) {
        throw new IdempotencyKeyReusedError();
      }
      return { replayed: true, bookingId: original.id };
    }

    const bookingId = inserted.rows[0].id;
    await enforcePurchaseLimit(client, userId, items);

    for (const item of items) {
      await client.query(
        `INSERT INTO booking_items (booking_id, tier_code, quantity, unit_price_cents)
         VALUES ($1, $2, $3, $4)`,
        [bookingId, item.tierCode, item.quantity, prices.get(item.tierCode)],
      );
      await holdTickets(client, bookingId, item.tierCode, item.quantity);
    }

    return { replayed: false, bookingId, totalCents };
  });
}

/** Counts tickets the user already bought or is checking out right now. */
async function enforcePurchaseLimit(client: DbClient, userId: string, items: OrderItem[]) {
  const { rows } = await client.query<{ tier_code: string; owned: number }>(
    `SELECT k.tier_code, count(*)::int AS owned
     FROM tickets k
     JOIN bookings b ON b.id = k.booking_id
     WHERE b.user_id = $1
       AND k.tier_code = ANY($2)
       AND (k.status = 'sold' OR (k.status = 'held' AND k.held_until >= now()))
     GROUP BY k.tier_code`,
    [userId, items.map((item) => item.tierCode)],
  );
  const owned = new Map(rows.map((row) => [row.tier_code, row.owned]));

  for (const item of items) {
    const alreadyOwned = owned.get(item.tierCode) ?? 0;
    if (alreadyOwned + item.quantity > config.maxTicketsPerUserPerTier) {
      throw new PurchaseLimitError(item.tierCode, config.maxTicketsPerUserPerTier, alreadyOwned);
    }
  }
}

function hashOrder(items: OrderItem[]): string {
  return createHash('sha256').update(JSON.stringify(items)).digest('hex');
}

/**
 * Guard 1 against double-booking: claim tickets under a row lock.
 *
 * Two buyers running this at the same moment can never get the same ticket:
 * - `FOR UPDATE` locks each ticket we pick until our transaction ends.
 * - `SKIP LOCKED` makes the other buyer skip those locked tickets and take the
 *   next free ones, instead of waiting for us. Nobody blocks, nobody collides.
 *
 * If there are not enough free tickets we throw, which rolls back the whole
 * order. A booking is all-or-nothing across every tier in it.
 */
async function holdTickets(
  client: DbClient,
  bookingId: string,
  tierCode: string,
  quantity: number,
): Promise<void> {
  const held = await client.query(
    `UPDATE tickets
     SET status = 'held',
         booking_id = $1,
         held_until = now() + make_interval(secs => $4)
     WHERE id IN (
       SELECT id FROM tickets
       WHERE tier_code = $2
         AND (status = 'available' OR (status = 'held' AND held_until < now()))
       ORDER BY id
       LIMIT $3
       FOR UPDATE SKIP LOCKED
     )`,
    [bookingId, tierCode, quantity, config.holdTtlSeconds],
  );

  if (held.rowCount !== quantity) {
    throw new SoldOutError(tierCode, quantity, held.rowCount ?? 0);
  }
}

/**
 * Guard 2: only the buyer who still holds the tickets can buy them.
 *
 * A hold can expire during a slow payment, and another buyer may then claim
 * those tickets. So we only sell tickets that still carry our booking_id, and
 * only if we still have all of them. Returns false otherwise (the caller
 * refunds the payment).
 */
async function confirmBooking(bookingId: string, paymentRef: string): Promise<boolean> {
  return withTransaction(async (client) => {
    const booking = await client.query<{ expected: number }>(
      `SELECT (SELECT sum(quantity) FROM booking_items WHERE booking_id = b.id)::int AS expected
       FROM bookings b
       WHERE b.id = $1 AND b.status = 'pending'
       FOR UPDATE`,
      [bookingId],
    );
    if (booking.rowCount === 0) return false;

    const sold = await client.query(
      `UPDATE tickets
       SET status = 'sold', held_until = NULL
       WHERE booking_id = $1 AND status = 'held'`,
      [bookingId],
    );

    if (sold.rowCount !== booking.rows[0].expected) {
      // Throwing rolls back the partial update; the caller then fails the booking.
      throw new HoldLostError();
    }

    await client.query(
      `UPDATE bookings
       SET status = 'confirmed', payment_ref = $2, updated_at = now()
       WHERE id = $1`,
      [bookingId, paymentRef],
    );
    return true;
  }).catch((error) => {
    if (error instanceof HoldLostError) return false;
    throw error;
  });
}

class HoldLostError extends Error {}

async function failBooking(bookingId: string, reason: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE bookings
       SET status = 'failed', failure_reason = $2, updated_at = now()
       WHERE id = $1 AND status = 'pending'`,
      [bookingId, reason],
    );
    await client.query(
      `UPDATE tickets
       SET status = 'available', booking_id = NULL, held_until = NULL
       WHERE booking_id = $1 AND status = 'held'`,
      [bookingId],
    );
  });
}

/**
 * Housekeeping for abandoned checkouts: bookings still pending after the hold
 * time are marked failed and their held tickets released. Correctness does not
 * depend on this (expired holds already count as available); it keeps booking
 * history accurate. SKIP LOCKED leaves alone any booking being confirmed right
 * now, and lets several API instances run this at the same time safely.
 */
export async function expireAbandonedBookings(): Promise<number> {
  return withTransaction(async (client) => {
    const expired = await client.query<{ id: string }>(
      `UPDATE bookings
       SET status = 'failed',
           failure_reason = 'Reservation expired before payment completed.',
           updated_at = now()
       WHERE id IN (
         SELECT id FROM bookings
         WHERE status = 'pending' AND created_at < now() - make_interval(secs => $1)
         ORDER BY created_at
         LIMIT 500
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id`,
      [config.holdTtlSeconds],
    );

    const ids = expired.rows.map((row) => row.id);
    if (ids.length > 0) {
      await client.query(
        `UPDATE tickets
         SET status = 'available', booking_id = NULL, held_until = NULL
         WHERE booking_id = ANY($1) AND status = 'held'`,
        [ids],
      );
    }
    return ids.length;
  });
}

export async function getBooking(bookingId: string): Promise<Booking> {
  const [booking] = await selectBookings('b.id = $1', [bookingId]);
  if (!booking) throw new NotFoundError(`Booking ${bookingId} not found.`);
  return booking;
}

export async function listBookingsForUser(userId: string, limit = 20): Promise<Booking[]> {
  return selectBookings('b.user_id = $1 ORDER BY b.created_at DESC LIMIT $2', [userId, limit]);
}

async function selectBookings(whereClause: string, params: unknown[]): Promise<Booking[]> {
  const { rows } = await pool.query<Booking>(
    `SELECT b.id,
            b.user_id         AS "userId",
            b.status,
            b.total_cents     AS "totalCents",
            b.failure_reason  AS "failureReason",
            b.created_at      AS "createdAt",
            (SELECT json_agg(json_build_object(
                      'tierCode', i.tier_code,
                      'tierName', t.name,
                      'quantity', i.quantity,
                      'unitPriceCents', i.unit_price_cents
                    ) ORDER BY t.sort_order)
             FROM booking_items i
             JOIN ticket_tiers t ON t.code = i.tier_code
             WHERE i.booking_id = b.id) AS items,
            (SELECT coalesce(json_agg(k.label ORDER BY k.id), '[]')
             FROM tickets k
             WHERE k.booking_id = b.id AND k.status = 'sold') AS tickets
     FROM bookings b
     WHERE ${whereClause}`,
    params,
  );
  return rows;
}

async function loadPrices(client: DbClient, tierCodes: string[]): Promise<Map<string, number>> {
  const { rows } = await client.query<{ code: string; price_cents: number }>(
    'SELECT code, price_cents FROM ticket_tiers WHERE code = ANY($1)',
    [tierCodes],
  );
  const prices = new Map(rows.map((row) => [row.code, row.price_cents]));

  const unknown = tierCodes.filter((code) => !prices.has(code));
  if (unknown.length > 0) {
    throw new ValidationError(`Unknown ticket tier: ${unknown.join(', ')}`);
  }
  return prices;
}

/**
 * Merges duplicate tiers and drops zero quantities. Sorting by tier code means
 * every transaction locks tiers in the same order, which rules out deadlocks.
 */
function normaliseItems(items: { tierCode: string; quantity: number }[]) {
  const totals = new Map<string, number>();
  for (const { tierCode, quantity } of items) {
    totals.set(tierCode, (totals.get(tierCode) ?? 0) + quantity);
  }

  const merged = [...totals.entries()]
    .filter(([, quantity]) => quantity > 0)
    .map(([tierCode, quantity]) => ({ tierCode, quantity }))
    .sort((a, b) => a.tierCode.localeCompare(b.tierCode));

  if (merged.length === 0) {
    throw new ValidationError('Select at least one ticket.');
  }
  return merged;
}
