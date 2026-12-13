import { pool } from '../db/pool.js';

export interface TierAvailability {
  code: string;
  name: string;
  priceCents: number;
  capacity: number;
  available: number;
}

export async function listTiers(): Promise<TierAvailability[]> {
  // A hold whose timer ran out counts as available again, so tickets from
  // abandoned checkouts return to sale without needing a cleanup job.
  const { rows } = await pool.query<TierAvailability>(`
    SELECT t.code,
           t.name,
           t.price_cents AS "priceCents",
           t.capacity,
           count(k.id) FILTER (
             WHERE k.status = 'available'
                OR (k.status = 'held' AND k.held_until < now())
           )::int AS available
    FROM ticket_tiers t
    LEFT JOIN tickets k ON k.tier_code = t.code
    GROUP BY t.code
    ORDER BY t.sort_order
  `);
  return rows;
}
