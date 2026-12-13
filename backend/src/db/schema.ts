export const schemaSql = `
CREATE TABLE IF NOT EXISTS ticket_tiers (
  code         TEXT PRIMARY KEY,
  name         TEXT    NOT NULL,
  price_cents  INTEGER NOT NULL CHECK (price_cents >= 0),
  capacity     INTEGER NOT NULL CHECK (capacity >= 0),
  sort_order   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS bookings (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          TEXT        NOT NULL,
  idempotency_key  TEXT        NOT NULL,
  status           TEXT        NOT NULL CHECK (status IN ('pending', 'confirmed', 'failed')),
  total_cents      INTEGER     NOT NULL,
  failure_reason   TEXT,
  payment_ref      TEXT,
  request_hash     TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);

-- For databases created before request_hash existed.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS request_hash TEXT;

CREATE INDEX IF NOT EXISTS bookings_user_idx ON bookings (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bookings_pending_idx ON bookings (created_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS booking_items (
  booking_id        UUID    NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
  tier_code         TEXT    NOT NULL REFERENCES ticket_tiers (code),
  quantity          INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents  INTEGER NOT NULL,
  PRIMARY KEY (booking_id, tier_code)
);

-- Guard 3 against double-booking: one row per physical ticket, and a row can
-- point at only one booking. "Two owners of one ticket" cannot be stored.
-- The CHECK below keeps status, booking_id and held_until consistent.
CREATE TABLE IF NOT EXISTS tickets (
  id          BIGSERIAL PRIMARY KEY,
  tier_code   TEXT        NOT NULL REFERENCES ticket_tiers (code),
  label       TEXT        NOT NULL UNIQUE,
  status      TEXT        NOT NULL DEFAULT 'available'
                          CHECK (status IN ('available', 'held', 'sold')),
  booking_id  UUID        REFERENCES bookings (id),
  held_until  TIMESTAMPTZ,
  CHECK (
    (status = 'available' AND booking_id IS NULL AND held_until IS NULL) OR
    (status = 'held'      AND booking_id IS NOT NULL AND held_until IS NOT NULL) OR
    (status = 'sold'      AND booking_id IS NOT NULL AND held_until IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS tickets_tier_status_idx ON tickets (tier_code, status, id);
CREATE INDEX IF NOT EXISTS tickets_booking_idx ON tickets (booking_id);
`;

export interface TierSeed {
  code: string;
  name: string;
  priceCents: number;
  capacity: number;
}

export const defaultTiers: TierSeed[] = [
  { code: 'VIP', name: 'VIP', priceCents: 100_00, capacity: 100 },
  { code: 'FRONT_ROW', name: 'Front Row', priceCents: 50_00, capacity: 200 },
  { code: 'GA', name: 'General Admission', priceCents: 10_00, capacity: 1000 },
];
