import { pool } from '../db/pool.js';
import { NotFoundError } from '../errors.js';

export interface TierAvailability {
  code: string;
  name: string;
  priceCents: number;
  capacity: number;
  available: number;
}

export interface AvailableTicketsPage {
  tierCode: string;
  total: number;
  tickets: { id: number; label: string }[];
}

// A hold whose timer ran out counts as available again, so tickets from
// abandoned checkouts return to sale without needing a cleanup job.
const IS_AVAILABLE = `(k.status = 'available' OR (k.status = 'held' AND k.held_until < now()))`;

export async function listTiers(): Promise<TierAvailability[]> {
  const { rows } = await pool.query<TierAvailability>(`
    SELECT t.code,
           t.name,
           t.price_cents AS "priceCents",
           t.capacity,
           count(k.id) FILTER (WHERE ${IS_AVAILABLE})::int AS available
    FROM ticket_tiers t
    LEFT JOIN tickets k ON k.tier_code = t.code
    GROUP BY t.code
    ORDER BY t.sort_order
  `);
  return rows;
}

export async function listAvailableTickets(
  tierCode: string,
  limit: number,
  offset: number,
): Promise<AvailableTicketsPage> {
  const tier = await pool.query('SELECT 1 FROM ticket_tiers WHERE code = $1', [tierCode]);
  if (tier.rowCount === 0) throw new NotFoundError(`Ticket tier ${tierCode} not found.`);

  const { rows } = await pool.query<{ id: string; label: string; total: number }>(
    `SELECT k.id, k.label, count(*) OVER ()::int AS total
     FROM tickets k
     WHERE k.tier_code = $1 AND ${IS_AVAILABLE}
     ORDER BY k.id
     LIMIT $2 OFFSET $3`,
    [tierCode, limit, offset],
  );

  return {
    tierCode,
    total: rows[0]?.total ?? (await countAvailable(tierCode)),
    tickets: rows.map((row) => ({ id: Number(row.id), label: row.label })),
  };
}

async function countAvailable(tierCode: string): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM tickets k WHERE k.tier_code = $1 AND ${IS_AVAILABLE}`,
    [tierCode],
  );
  return rows[0].count;
}
