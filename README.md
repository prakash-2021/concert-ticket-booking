# Concert Ticket Booking

An end-to-end ticket booking app for a single concert with three tiers:

| Tier              | Price | Seeded capacity |
| ----------------- | ----- | --------------- |
| VIP               | $100  | 100             |
| Front Row         | $50   | 200             |
| General Admission | $10   | 1,000           |

- **Frontend:** React + TypeScript (Vite)
- **Backend:** Node.js + TypeScript (Express 5)
- **Database:** PostgreSQL 16

Users can see how many tickets are left in each tier, open a tier to see the individual tickets still for sale, book one or more tickets across tiers in a single order, simulate a declined payment, and see their booking history. The concert time is shown both in venue time and in the buyer's own timezone. Users are mocked: the browser makes up a user id and sends it as a header. A "Switch user" button lets you act as a second buyer.

---

## Requirements checklist

| Requirement | Where it is met |
| --- | --- |
| React + TypeScript frontend, Node.js + TypeScript backend | [frontend/](frontend/), [backend/](backend/) |
| Tiers VIP $100, Front Row $50, GA $10 | Seeded in [backend/src/db/schema.ts](backend/src/db/schema.ts); prices stored in cents |
| UI to view all available tickets (required) | "View tickets" on each tier card lists the individual tickets still for sale ([AvailableTickets.tsx](frontend/src/components/AvailableTickets.tsx)) |
| Quantities per tier (optional) | Each tier card shows "N of M left" with a bar, refreshed every 5 seconds |
| UI and API to book 1+ tickets per tier | Quantity buttons + order summary in the UI; `POST /api/bookings` accepts several tiers in one order |
| No double-booking | Four guards: row locks (`FOR UPDATE SKIP LOCKED`), owner check on payment, one row per ticket, idempotency keys. See [How double-booking is prevented](#how-double-booking-is-prevented), the race demo (`npm run demo:race`) and the concurrency tests |
| Global users, USD only | All prices formatted as USD; concert time shown in venue time and the buyer's local time |
| Transactional store | PostgreSQL |
| Simulated payments | [paymentService.ts](backend/src/services/paymentService.ts), with a "Simulate a declined payment" checkbox in the UI |
| No auth, mocked users | `X-User-Id` header; the UI makes up a user and can switch users |
| 99.99% availability, 1M DAU / 50k concurrent, p95 < 500 ms | Discussed in [Scaling, availability and performance](#scaling-availability-and-performance) |
| Demonstrate, discuss and comment the concurrency handling | Demo script [race-demo.ts](backend/scripts/race-demo.ts), the README section below, and comments marked "Guard 1–4" in [bookingService.ts](backend/src/services/bookingService.ts) and [schema.ts](backend/src/db/schema.ts) |
| Trade-offs and decisions | [Trade-offs and decisions](#trade-offs-and-decisions) |
| Tests (bonus) | 19 backend integration tests on real Postgres, 11 frontend tests |

---

## Running it

### Option 1: Docker (everything)

```bash
docker compose up --build
```

- App: http://localhost:8080
- API: http://localhost:4000

The API creates the schema and seeds tickets on startup.

### Option 2: Local development

Requires Node 20+ and a Postgres instance. The quickest way to get Postgres is to start only the database from compose. It is published on host port **5433** so it does not clash with a Postgres already running on 5432:

```bash
docker compose up -d db
```

Backend:

```bash
cd backend
npm install
npm run dev          # http://localhost:4000
npm run db:reset     # optional: drop everything and re-seed
```

Frontend (in another terminal):

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173, proxies /api to :4000
```

### Configuration

All backend settings are environment variables with working defaults (see [backend/src/config.ts](backend/src/config.ts)):

| Variable               | Default                                                  | Purpose                                         |
| ---------------------- | -------------------------------------------------------- | ----------------------------------------------- |
| `DATABASE_URL`         | `postgres://ticketing:ticketing@localhost:5433/ticketing` | Postgres connection                             |
| `PORT`                 | `4000`                                                   | API port                                        |
| `HOLD_TTL_SECONDS`     | `300`                                                    | How long a reservation is held during checkout  |
| `PAYMENT_LATENCY_MS`   | `150`                                                    | Simulated payment provider latency              |
| `PAYMENT_FAILURE_RATE` | `0`                                                      | Fraction of payments to decline at random (0–1) |
| `MAX_TICKETS_PER_USER_PER_TIER` | `10`                                            | Most tickets one user can own in a tier, across all orders |
| `BOOKING_RATE_LIMIT_PER_MINUTE` | `30`                                            | Booking attempts allowed per user per minute    |
| `EXPIRY_SWEEP_SECONDS` | `60`                                                     | How often abandoned checkouts are cleaned up    |

### Tests

The tests are integration tests against a real Postgres. That is deliberate: the guarantees I want to prove come from database locking, and a mock would not show them. The compose database already creates a `ticketing_test` database.

```bash
docker compose up -d db
cd backend
npm test
```

Use `TEST_DATABASE_URL` to point the tests at a different database.

Frontend tests (Vitest + React Testing Library, no database needed):

```bash
cd frontend
npm test
```

What is covered:

- 100 buyers racing for the last 20 VIP tickets: exactly 20 succeed, 80 get `409 SOLD_OUT`, and no ticket is sold twice.
- 60 concurrent multi-tier orders: every sold ticket belongs to exactly one booking, and the counts add up.
- The same idempotency key sent 10 times at once creates exactly one booking.
- A declined payment releases the held tickets.
- An order is all-or-nothing: if one tier is short, no tier is booked.
- Expired holds can be bought by someone else.
- Request validation.
- Listing individual available tickets, with paging, and that sold tickets disappear from the list.
- Reusing an idempotency key for a different order is rejected.
- The per-user limit counts all of a user's orders, holds when one user sends 5 orders at the same moment, and ignores failed bookings.
- Abandoned checkouts are expired and their tickets released, while checkouts still in progress are left alone.
- Rate limiting blocks a user after too many attempts without affecting other users.

Frontend tests cover the cart total, lowering a cart quantity when fewer tickets are left, the quantity buttons and their limits, a full checkout, and that a retry after a network error reuses the same idempotency key (while a new attempt after a definite answer uses a new one).

---

## API

The caller identifies itself with `X-User-Id` (auth is out of scope).

| Method | Path                | Description                                        |
| ------ | ------------------- | -------------------------------------------------- |
| GET    | `/api/tiers`        | Tiers with price, capacity and tickets available   |
| GET    | `/api/tiers/:code/tickets?limit=&offset=` | The individual tickets still for sale in a tier (paged, `limit` up to 1000) |
| POST   | `/api/bookings`     | Book tickets. Requires `Idempotency-Key` header    |
| GET    | `/api/bookings`     | The caller's most recent bookings                  |
| GET    | `/api/bookings/:id` | A single booking                                   |
| GET    | `/health`           | Liveness + database check                          |

Example:

```bash
curl -X POST http://localhost:4000/api/bookings \
  -H 'Content-Type: application/json' \
  -H 'X-User-Id: alice' \
  -H 'Idempotency-Key: 6f1c0b9e-0c0e-4a51-9a1b-0e0a3c1d2f10' \
  -d '{"items": [{"tierCode": "VIP", "quantity": 2}, {"tierCode": "GA", "quantity": 1}]}'
```

Responses:

- `201` with `{ booking }`. Check `booking.status`: `confirmed`, or `failed` with a `failureReason` (for example, payment declined).
- `200` with the original booking if the idempotency key was already used.
- `409 SOLD_OUT` if a tier does not have enough tickets. Nothing is booked.
- `409 PURCHASE_LIMIT` if the user would own more than 10 tickets in a tier across all their orders.
- `422 IDEMPOTENCY_KEY_REUSED` if the key was already used for a different order.
- `429 RATE_LIMITED` after too many booking attempts in a minute.
- `400 VALIDATION_ERROR` for bad input (unknown tier, quantity outside 1–10 per tier, missing headers).

Prices are stored and sent as integer cents, so there are no floating-point rounding errors. The UI formats them as USD.

---

## How double-booking is prevented

### The problem

The obvious way to book a ticket is "find a free ticket, then mark it as mine". Between those two steps, another buyer can find the same free ticket:

```
Buyer A: SELECT a free ticket   -> VIP-001
Buyer B: SELECT a free ticket   -> VIP-001   (A has not saved yet)
Buyer A: mark VIP-001 as sold   -> "You got VIP-001!"
Buyer B: mark VIP-001 as sold   -> "You got VIP-001!"   <- double-booked
```

### See it happen, then see it fixed

`npm run demo:race` (in `backend/`) runs the same race twice: 50 buyers try to buy 10 VIP tickets at the same moment. The first run uses the naive approach above, the second uses this app's real booking code. Real output:

```
1) Without locking (read, then write)
  Buyers told "you got a ticket":        50
  Different tickets handed out:          1
  Buyers sharing a ticket with someone:  49
  ✗ DOUBLE-BOOKED

2) With row locks (this app)
  Confirmed bookings:                    10
  Told "sold out":                       40
  Different tickets handed out:          10
  Tickets marked sold in the database:   10
  Buyers sharing a ticket with someone:  0
  ✓ no double-booking

3) Same request sent 10 times at once (double click, retries)
  Requests:                              10
  Bookings created:                      1
  Tickets sold:                          2
  ✓ booked once
```

The numbers in run 1 change a little from run to run, because they depend on timing. Run 2 is always exactly 10 confirmed and 40 sold out.

The demo wipes the database it runs on, so it uses the test database by default:

```bash
docker compose up -d db
cd backend && npm run demo:race
```

### The four guards

| # | Guard | Stops | Code |
| - | ----- | ----- | ---- |
| 1 | Row lock when claiming tickets | Two buyers taking the same ticket | `holdTickets` in [bookingService.ts](backend/src/services/bookingService.ts) |
| 2 | Only the current holder can buy | Selling a ticket whose hold expired and was taken by someone else | `confirmBooking` in [bookingService.ts](backend/src/services/bookingService.ts) |
| 3 | One row per ticket, one owner per row | Bad data, even if application code has a bug | `tickets` table in [schema.ts](backend/src/db/schema.ts) |
| 4 | Idempotency key | The same request booking twice (double click, retry) | `reserveTickets` in [bookingService.ts](backend/src/services/bookingService.ts) |

**Guard 1: claim tickets under a row lock.** Finding and taking tickets is a single statement:

```sql
UPDATE tickets
SET status = 'held', booking_id = $1, held_until = now() + interval '5 minutes'
WHERE id IN (
  SELECT id FROM tickets
  WHERE tier_code = $2 AND status = 'available'   -- (or an expired hold)
  ORDER BY id
  LIMIT $3
  FOR UPDATE SKIP LOCKED
)
```

- `FOR UPDATE` locks the chosen tickets until the transaction ends, so nobody else can take them.
- `SKIP LOCKED` makes the other buyers skip the locked tickets and take the next free ones, instead of waiting. When thousands of people click "buy" at once, nobody queues and nobody collides.
- If fewer tickets come back than were ordered, the whole transaction rolls back. An order is all-or-nothing, even across tiers.
- Tiers are always locked in the same order, so two orders can never deadlock.

The same race again, with the lock:

```
Buyer A: lock + take a free ticket  -> VIP-001
Buyer B: lock + take a free ticket  -> VIP-001 is locked, skip it -> VIP-002
```

**Guard 2: only the current holder can buy.** A hold lasts 5 minutes. If payment takes longer, the hold expires and another buyer may claim those tickets. When payment succeeds, we mark as sold only the tickets that still carry our `booking_id`, and only if we still have all of them. Otherwise the booking fails and the payment is refunded.

**Guard 3: the data itself cannot hold a double-booking.** Each ticket is a row with exactly one `booking_id` column, so "two owners of one ticket" cannot be stored. A `CHECK` constraint keeps `status`, `booking_id` and `held_until` consistent (for example, a sold ticket must have an owner).

**Guard 4: idempotency key.** Each booking request carries an `Idempotency-Key` header, and `(user_id, idempotency_key)` is unique in the database. If the same request arrives twice at the same moment, Postgres makes the second insert wait for the first one, then returns the existing booking. A hash of the order is stored with the key, so reusing a key for a *different* order is rejected with `422` instead of quietly returning the old booking. The frontend creates one key per checkout and reuses it when retrying after a network error.

### Why payment happens outside the lock

Booking runs in three short steps:

1. **Reserve** (one transaction): lock and hold the tickets, create a `pending` booking.
2. **Charge**: call the payment provider, with no transaction open.
3. **Settle** (one transaction): mark the tickets `sold` and the booking `confirmed`, or release the tickets if payment failed.

Holding a lock while waiting for a payment provider would make every other buyer wait too. With this split, locks are held for a few milliseconds. If the server crashes between steps, the hold simply expires and the tickets go back on sale. Correctness never depends on a cleanup job; a small background job only tidies up (see below).

### Where it is tested

[backend/test/bookings.test.ts](backend/test/bookings.test.ts) runs these races against a real Postgres:

- 100 buyers for the last 20 tickets: exactly 20 succeed, and every sold ticket is unique.
- 60 concurrent orders across two tiers: every ticket ends up with exactly one booking.
- The same request sent 10 times at once: one booking.
- Expired holds can be bought by someone else.

---

## Limits and housekeeping

- **Per-user limit.** One person can own at most 10 tickets per tier, counted across all their orders (bought or currently in checkout). To make this hold when someone sends several orders at once, each booking transaction first takes a lock for that user (`pg_advisory_xact_lock`). Bookings by the same user run one after another; bookings by different users are not affected.
- **Rate limiting.** `POST /api/bookings` allows 30 attempts per user per minute and returns `429` after that. The counter is kept in memory, which is fine for one instance; with several instances it would move to a shared store such as Redis.
- **Abandoned checkouts.** Every minute, a background job marks bookings that are still `pending` after the hold time as `failed` and releases their held tickets. It uses `SKIP LOCKED`, so it never touches a booking that is being confirmed at that moment, and several API instances can run it at the same time safely.

---

## Trade-offs and decisions

| Decision | Why | Cost |
| --- | --- | --- |
| Postgres row locks as the source of truth | Correctness comes from the database, not from application code or a distributed lock that could be wrong | One write primary per inventory partition (see scaling) |
| One row per ticket + `SKIP LOCKED` | No single hot row; buyers do not queue; ready for assigned seats | More rows than a counter; availability is a `COUNT` (cheap with the index, and cacheable) |
| Hold, then charge, then settle | No locks held during slow external calls; crash-safe because holds expire | Two transactions instead of one; one extra edge case (expired hold) to handle |
| Expired holds counted as available in queries | Tickets go back on sale the moment a hold expires, without waiting for any job | A background job is still needed to mark abandoned bookings as failed, so history is accurate (it runs every minute) |
| `SKIP LOCKED` may report "sold out" early | Throughput under contention | If the last 3 tickets are held by a checkout that later fails, a buyer can be told "sold out" a moment too early. They can retry and succeed. I think this is better than making buyers wait on locks |
| Simulated payment inside the request | Keeps the demo simple, and the user gets one clear answer | With a real provider I would return `pending` right away and confirm through a webhook (see below) |
| Idempotency key scoped per user, with a hash of the order | Keys from different users cannot collide; reusing a key for a different order is caught (`422`) | The test-only `simulatePaymentFailure` flag is not part of the hash |
| Max 10 tickets per tier per user, enforced with a per-user advisory lock | The limit cannot be beaten by sending orders in parallel | Orders from the same user run one at a time (a few milliseconds each). Since users are mocked, a determined scalper could create many user ids; real accounts and payment-card checks would close that gap |
| In-memory rate limiter | No extra infrastructure for a single instance | Each instance counts separately; use Redis when scaling out |
| Integration tests on real Postgres | They prove the locking actually works | Tests need a running database |
| Migrations as idempotent SQL run at startup | Simple for a take-home | Production would use a migration tool (e.g. node-pg-migrate) run once per deploy |

---

## Scaling, availability and performance

None of this is implemented; it describes how the design would grow to the stated targets: about 1M daily active users, 50,000 concurrent users at peak, 99.99% availability, and booking p95 under 500 ms for users worldwide.

### Traffic shape

Almost all traffic is reads (people looking at availability). Writes come in bursts when a sale opens. If 50,000 people are online and 10% click "buy" within the same 10 seconds, that is about 500 bookings per second, with spikes of a few thousand. Each booking is two short transactions that touch a few rows. A single well-sized Postgres primary can handle that, and because of `SKIP LOCKED` buyers do not block each other.

### Reads: cache and serve from the edge

- `GET /api/tiers` is the hottest endpoint. Serve it through a CDN or a regional Redis cache with a 1–2 second TTL. Showing a count that is a second old is fine, because the booking transaction is what really decides, not the number on the screen.
- For a smoother UI, availability changes can be pushed to clients (Server-Sent Events or WebSockets) instead of each client polling every 5 seconds.
- History and booking lookups can go to read replicas.

### Writes: keep the source of truth in one place per event

- Inventory for one event lives in one Postgres primary. That keeps locking simple and correct. Different events can live on different database clusters (shard by `event_id`), so a huge sale for one concert does not slow down the others.
- Put each event's primary in the region closest to the venue. Most buyers for a concert are local, so most writes stay inside one region.
- For really extreme sales (millions of users for 1,000 tickets), put a **virtual waiting room** in front of the booking endpoint: let users in at the rate the database can handle and show everyone else their place in the queue. This protects the database and is fairer to users than random errors.
- Use connection pooling (PgBouncer) so many API instances can share a limited number of database connections.

### Global users and p95 < 500 ms

Rough latency budget for one booking from far away:

| Step | Time |
| --- | --- |
| Client to nearest edge (TLS ends there) | 10–40 ms |
| Edge to the event's home region over the provider's backbone | 50–150 ms |
| Reserve transaction | 5–20 ms |
| Payment authorisation | 100–250 ms |
| Settle transaction | 5–15 ms |

That is about 170–475 ms in the worst realistic case. To keep a safe margin:

- The API servers run in the same region as the database, so every database round trip is under 1 ms.
- No locks are held during the payment call, so slow payments do not slow down other buyers.
- With a real provider, return `202 pending` right after the reserve step and confirm through the provider's webhook. Then the user-facing request time no longer depends on the payment provider at all, and p95 is mostly network time plus one short transaction.
- Watch p95/p99 per region, together with lock wait time and connection pool saturation.

### 99.99% availability

That allows about 52 minutes of downtime per year, so no single machine, availability zone or deploy can be allowed to take the system down.

- **API:** stateless, so it runs as several instances across at least 3 availability zones behind a load balancer with health checks (`/health`). Rolling or blue/green deploys, so a bad release can be rolled back quickly.
- **Database:** a managed Postgres with a synchronous standby in another zone and automatic failover (e.g. Aurora, Cloud SQL HA or Patroni). Failover takes roughly 30 seconds, and because the replica is synchronous, no confirmed booking is lost. An asynchronous replica in a second region is there for disaster recovery.
- **Multiple regions:** a global load balancer (anycast/DNS) sends users to a healthy region. Read traffic (catalog, availability) can be served from any region. Booking writes go to the event's home region, and if that whole region is down, the standby region is promoted.
- **Safe retries:** idempotency keys mean clients and load balancers can retry a booking during a failover without the risk of booking twice. The hold expiry means a crash halfway through never leaves tickets stuck.
- **Graceful degradation:** if the payment provider is slow or down, a circuit breaker stops new checkouts with a clear message, while browsing continues to work. Payment calls have timeouts and retries with backoff.
- **Observability:** alerts on error rate, latency, failover events, and on business invariants (for example, sold tickets must never exceed capacity), plus regular failover drills.

---

## What I would do next

- Return `pending` right away and confirm the payment through the provider's webhook.
- Move the rate limiter to a shared store (Redis) once there is more than one API instance.
- Push availability updates to the UI instead of polling.
- Support multiple events (`event_id` on tiers) and assigned seating, which the ticket-row model already allows.
- A load test (k6) for the booking endpoint to measure p95 under realistic traffic.

## Project layout

```
backend/
  src/
    db/            schema, connection pool, migrate + seed
    services/      booking logic (locking, holds, settle), availability, mock payments
    routes/        HTTP layer and request validation
  test/            integration tests, including concurrency
  scripts/         race-demo.ts: shows double-booking without locks, and none with them
frontend/
  src/
    components/    tier cards, order summary, booking result, booking history
    api.ts         typed API client
docker-compose.yml
```
