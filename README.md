# Concert Ticket Booking

A ticket booking app for one concert, built with **React + TypeScript**, **Node.js + TypeScript (Express)** and **PostgreSQL**.

| Tier              | Price | Tickets |
| ----------------- | ----- | ------- |
| VIP               | $100  | 100     |
| Front Row         | $50   | 200     |
| General Admission | $10   | 1,000   |

**What you can do in the app:**

- See how many tickets are left in each tier, and the individual tickets still for sale.
- Book tickets from one or more tiers in a single order.
- Simulate a declined payment.
- See your booking history.

**Details:**

- Users are mocked: the browser creates a user id, and **Switch user** lets you act as a second buyer.
- Prices are shown in USD.
- The concert time is shown in venue time and in your own timezone.

---

## Quick start

```bash
docker compose up --build
```

Open **http://localhost:8080** (API on http://localhost:4000). The database is created and seeded on startup.

<details>
<summary>Run without Docker for the app (local development)</summary>

```bash
docker compose up -d db                     # Postgres on port 5433
cd backend && npm install && npm run dev    # API on :4000
```

In a second terminal:

```bash
cd frontend && npm install && npm run dev   # UI on :5173
```

`npm run db:reset` in `backend/` wipes and re-seeds the database. Settings are environment variables with defaults in [config.ts](backend/src/config.ts) (hold time, payment latency and failure rate, per-user limit, rate limit).

</details>

### Tests and demo

```bash
docker compose up -d db
cd backend
npm test             # 19 integration tests on a real Postgres
npm run demo:race    # shows double-booking prevention (see below)
cd ../frontend
npm test             # 11 UI tests
```

The backend tests use a real database on purpose. The protection against double-booking comes from database locks, and a mock would not prove anything.

---

## How double-booking is prevented

### The problem

The obvious approach is "find a free ticket, then mark it as mine". Between those two steps, another buyer can find the same ticket:

```
Buyer A: find a free ticket  -> VIP-001
Buyer B: find a free ticket  -> VIP-001   (A has not saved yet)
Buyer A: mark it sold        -> "You got VIP-001!"
Buyer B: mark it sold        -> "You got VIP-001!"   <- double-booked
```

### Proof: `npm run demo:race`

50 buyers try to buy 10 VIP tickets at the same moment. The script runs this once with the naive approach and once with this app's real code. Summary of a run (the numbers in part 1 vary with timing):

```
1) Without locking            2) With row locks (this app)     3) Same request sent 10x at once
  Told "you got a ticket": 50    Confirmed:        10            Bookings created: 1
  Different tickets:        1    Told "sold out":  40            ✓ booked once
  ✗ DOUBLE-BOOKED                Shared tickets:    0
                                 ✓ no double-booking
```

The demo uses the test database, because it wipes the data each time it runs.

### The four guards

Each guard is marked "Guard 1" to "Guard 4" in the code comments in [bookingService.ts](backend/src/services/bookingService.ts) and [schema.ts](backend/src/db/schema.ts).

**1. Row lock when taking tickets.** Finding and claiming tickets happens in one SQL statement:

```sql
UPDATE tickets SET status = 'held', booking_id = $1, held_until = now() + interval '5 minutes'
WHERE id IN (
  SELECT id FROM tickets
  WHERE tier_code = $2 AND status = 'available'
  ORDER BY id LIMIT $3
  FOR UPDATE SKIP LOCKED
)
```

- `FOR UPDATE` locks the chosen tickets, so nobody else can take them.
- `SKIP LOCKED` makes other buyers skip tickets that are locked and take the next free ones. Buyers never wait for each other and never get the same ticket.
- If there are not enough tickets, the whole order is cancelled. An order is all-or-nothing, even across tiers.

**2. Only the current holder can complete the purchase.** A hold lasts 5 minutes. If payment takes longer, someone else may take those tickets. After payment, tickets are marked sold only if they still belong to this booking. If they don't, the booking fails and the payment is refunded.

**3. The data cannot store a double-booking.** There is one database row per ticket, with a single `booking_id`. A `CHECK` constraint keeps the ticket's status, owner and hold time consistent.

**4. Idempotency key.** Every booking request sends an `Idempotency-Key`, which is unique per user in the database. A double click or a retry returns the same booking instead of creating a new one. Reusing a key for a *different* order is rejected with `422`.

### Payment happens outside the lock

Booking is three short steps:

1. **Reserve** (transaction): hold the tickets.
2. **Charge** the payment, with no lock held.
3. **Settle** (transaction): mark the tickets sold, or release them if payment failed.

Locks are held for only a few milliseconds, so a slow payment never makes other buyers wait. If the server crashes mid-booking, the hold expires and the tickets go back on sale automatically.

### Fair use

- **Per-user limit:** at most 10 tickets per tier per person, across all their orders. A per-user database lock (`pg_advisory_xact_lock`) stops anyone from getting around this by sending several orders at once.
- **Rate limit:** 30 booking attempts per user per minute; after that the API returns `429`.
- **Cleanup job:** every minute, checkouts that were never paid are marked failed and their tickets are released.

---

## API

All requests send `X-User-Id` (mock user). Prices are in cents.

| Method | Path                       | Description                                    |
| ------ | -------------------------- | ---------------------------------------------- |
| GET    | `/api/tiers`               | Tiers with price and tickets left              |
| GET    | `/api/tiers/:code/tickets` | Individual tickets still for sale (paged)      |
| POST   | `/api/bookings`            | Book tickets (needs `Idempotency-Key` header)  |
| GET    | `/api/bookings`            | Your bookings                                  |
| GET    | `/api/bookings/:id`        | One booking                                    |

```bash
curl -X POST http://localhost:4000/api/bookings \
  -H 'Content-Type: application/json' -H 'X-User-Id: alice' -H 'Idempotency-Key: order-1' \
  -d '{"items": [{"tierCode": "VIP", "quantity": 2}, {"tierCode": "GA", "quantity": 1}]}'
```

Responses:

- `201` with the booking. Its `status` is `confirmed`, or `failed` with a reason.
- `200` if the same request was already processed.
- `409` if the tier is sold out or you have reached the per-user limit.
- `422` if the idempotency key was reused for a different order.
- `429` if you have made too many attempts in a minute.
- `400` if the input is invalid.

---

## Trade-offs

| Decision | Why | Cost |
| --- | --- | --- |
| Postgres row locks decide who gets a ticket | Correctness is guaranteed by the database, not by app code | One write database per event (see scaling) |
| One row per ticket instead of a counter | Buyers don't all compete for one counter row; ready for assigned seats | More rows; availability is a count query (cheap with an index, easy to cache) |
| Hold, charge, then settle | No lock held during the slow payment call; safe if the server crashes | Two transactions, plus handling for a hold that expires mid-payment |
| `SKIP LOCKED` | Buyers never wait for each other | Can say "sold out" a moment early if the last tickets are in someone's checkout that later fails |
| Payment simulated inside the request | Simple, and the user gets one clear answer | A real provider would use `202 pending` plus a webhook |
| In-memory rate limiter | No extra infrastructure | Each server counts separately; use Redis with several servers |
| Mocked users | Auth is out of scope | Someone could invent new user ids to get past the per-user limit |
| Schema applied at startup | Simple for this project | Production would use a migration tool |

---

## Scaling, availability and performance

This section is a design discussion. None of it is implemented. Targets: **1M daily users**, **50k concurrent users**, **99.99% availability**, **booking p95 < 500 ms** for users worldwide.

**Traffic.** Most traffic is people checking availability. Bookings come in bursts when a sale opens. If 10% of 50k users click "buy" within 10 seconds, that is about 500 bookings per second. Each booking is two short transactions, which one well-sized Postgres server can handle. `SKIP LOCKED` keeps buyers from blocking each other.

**Reads.**
- Cache `GET /api/tiers` at the CDN or in Redis for 1–2 seconds. A count that is slightly out of date is fine, because the booking transaction makes the final decision.
- Push availability updates to the browser (Server-Sent Events) instead of polling.
- Serve booking history from read replicas.

**Writes.**
- Each event's tickets live in one Postgres database, placed in the region nearest the venue.
- Different events can use different databases (sharding by event).
- Use PgBouncer for connection pooling.
- For huge sales, a **virtual waiting room** lets buyers in at a rate the database can handle.

**p95 under 500 ms.** Rough budget for a buyer far from the venue:

| Step | Time |
| --- | --- |
| Buyer to nearest edge | 10–40 ms |
| Edge to the event's region | 50–150 ms |
| Database work | 10–35 ms |
| Payment | 100–250 ms |
| **Total, worst case** | **about 475 ms** |

The API runs next to its database, and no lock is held during payment. With a real payment provider, returning `202 pending` and confirming through a webhook takes payment out of the user's wait entirely.

**99.99% availability** allows about 52 minutes of downtime a year:

- **API servers:** they keep no state, so several copies run across 3 availability zones behind a load balancer with health checks. Rolling deploys allow a quick rollback.
- **Database:** managed Postgres with a synchronous standby and automatic failover (about 30 s, no confirmed booking lost). A replica in a second region covers disaster recovery.
- **Regions:** a global load balancer sends users to a healthy region. Browsing works from any region; bookings go to the event's home region.
- **Safe retries:** idempotency keys make retries during a failover safe, and expiring holds mean a crash never leaves tickets stuck.
- **Payment provider down:** a circuit breaker pauses checkout with a clear message while browsing keeps working.
- **Monitoring:** alerts on errors, latency, failovers, and on "sold tickets must never exceed capacity".

---

## What I would do next

- Confirm payments through a webhook (`202 pending`).
- Move the rate limiter to Redis when running several servers.
- Live availability updates instead of polling.
- Multiple events and assigned seating (the one-row-per-ticket model already supports it).
- A k6 load test to measure p95 under realistic traffic.

## Project layout

```
backend/
  src/db/          schema, connection, seed
  src/services/    booking logic, availability, mock payment
  src/routes/      HTTP endpoints and validation
  test/            integration tests (concurrency, idempotency, limits)
  scripts/         race-demo.ts
frontend/
  src/components/  tier cards, available tickets, order summary, booking history
  src/api.ts       API client
docker-compose.yml
```
