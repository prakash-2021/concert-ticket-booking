import { pool, withTransaction } from './pool.js';
import { defaultTiers, schemaSql, type TierSeed } from './schema.js';

export async function migrate(): Promise<void> {
  await pool.query(schemaSql);
}

/** Inserts tiers and their tickets. Does nothing if tiers already exist. */
export async function seed(tiers: TierSeed[] = defaultTiers): Promise<void> {
  await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT count(*)::int AS count FROM ticket_tiers');
    if (rows[0].count > 0) return;

    for (const [index, tier] of tiers.entries()) {
      await client.query(
        `INSERT INTO ticket_tiers (code, name, price_cents, capacity, sort_order)
         VALUES ($1, $2, $3, $4, $5)`,
        [tier.code, tier.name, tier.priceCents, tier.capacity, index],
      );

      await client.query(
        `INSERT INTO tickets (tier_code, label)
         SELECT $1, $1 || '-' || lpad(n::text, 5, '0')
         FROM generate_series(1, $2::int) AS n`,
        [tier.code, tier.capacity],
      );
    }
  });
}

export async function resetDatabase(tiers?: TierSeed[]): Promise<void> {
  await pool.query('DROP TABLE IF EXISTS tickets, booking_items, bookings, ticket_tiers CASCADE');
  await migrate();
  await seed(tiers);
}
