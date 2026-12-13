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
| No double-booking | Row locks with `FOR UPDATE SKIP LOCKED`, one row per ticket, idempotency keys. See [How double-booking is prevented](#how-double-booking-is-prevented) and the concurrency tests |
| Global users, USD only | All prices formatted as USD; concert time shown in venue time and the buyer's local time |
| Transactional store | PostgreSQL |
| Simulated payments | [paymentService.ts](backend/src/services/paymentService.ts), with a "Simulate a declined payment" checkbox in the UI |
| No auth, mocked users | `X-User-Id` header; the UI makes up a user and can switch users |
| 99.99% availability, 1M DAU / 50k concurrent, p95 < 500 ms | Discussed in [Scaling, availability and performance](#scaling-availability-and-performance) |
| Concurrency explained in README and code comments | This README plus comments in [bookingService.ts](backend/src/services/bookingService.ts) |
| Trade-offs and decisions | [Trade-offs and decisions](#trade-offs-and-decisions) |
| Tests (bonus) | 13 backend integration tests on real Postgres, 11 frontend tests |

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
- `400 VALIDATION_ERROR` for bad input (unknown tier, quantity outside 1–10 per tier, missing headers).

Prices are stored and sent as integer cents, so there are no floating-point rounding errors. The UI formats them as USD.

---

## How double-booking is prevented

This is the core of the design. The relevant code is in [backend/src/services/bookingService.ts](backend/src/services/bookingService.ts).

### Every ticket is a row

There is one row per physical ticket in `tickets`, with a `status` (`available`, `held`, `sold`) and a `booking_id`. A row can only point to one booking, so "two people own the same ticket" cannot be represented in the data. A `CHECK` constraint also makes sure `status`, `booking_id` and `held_until` always agree with each other.

### Claiming tickets uses `FOR UPDATE SKIP LOCKED`

```sql
UPDATE tickets
SET status = 'held', booking_id = $1, held_until = now() + interval '5 minutes'
WHERE id IN (
  SELECT id FROM tickets
  WHERE tier_code = $2
    AND (status = 'available' OR (status = 'held' AND held_until < now()))
  ORDER BY id
  LIMIT $3
  FOR UPDATE SKIP LOCKED
)
```

- `FOR UPDATE` puts a row lock on each chosen ticket until the transaction ends. No other transaction can claim those rows in the meantime.
- `SKIP LOCKED` makes concurrent buyers skip rows that someone else is locking, instead of waiting for them. Each buyer gets a different set of tickets, and buyers do not queue up behind each other. That matters a lot when thousands of people hit "buy" when a sale opens.
- If fewer rows come back than requested, the transaction rolls back. Orders are all-or-nothing across tiers.
- Tiers are always locked in the same (sorted) order, so two multi-tier orders cannot deadlock each other.

I chose one row per ticket over a counter (`UPDATE tiers SET available = available - n WHERE available >= n`). A counter is also correct and is cheaper, but every buyer in a tier then fights over the same single row, which turns into a queue at high traffic. Ticket rows also map directly to real seats if the venue has assigned seating later.

### Payment happens outside the lock

Booking is three short steps instead of one long transaction:

1. **Reserve** (transaction): create a `pending` booking and move tickets to `held`, with an expiry time.
2. **Charge**: call the payment provider. No database transaction or lock is open during this call.
3. **Settle** (transaction): on success, move our `held` tickets to `sold` and the booking to `confirmed`. On failure, release the tickets and mark the booking `failed`.

Keeping a transaction open across a network call to a payment provider would hold row locks and a database connection for hundreds of milliseconds or more. Under load, that drains the connection pool and blocks everyone.

Holds expire on their own. If the API crashes between steps 1 and 3, nobody has to clean up: once `held_until` passes, those tickets count as available again and can be claimed by the query above. No background job is needed for correctness.

There is one edge case: the payment succeeds, but the hold expired and someone else took the tickets in the meantime. Step 3 checks this. It only marks tickets as sold if they still belong to this booking, and the count must match what was ordered. If it does not match, the booking fails and the payment is refunded. A buyer can never end up with a charge and no tickets, or with fewer tickets than they paid for.

### Idempotency

`POST /api/bookings` requires an `Idempotency-Key`, and `bookings` has a `UNIQUE (user_id, idempotency_key)` constraint. The insert uses `ON CONFLICT DO NOTHING`. If two requests with the same key arrive at the same moment, Postgres makes the second insert wait for the first transaction. The second one then sees the conflict and returns the existing booking. So a double click, a client retry or a retry by a load balancer can never create a second booking or charge the user twice.

The frontend creates one key per checkout attempt and reuses it if the request fails on the network. It makes a new key only after the server has given a definite answer, or when the cart changes.

---

## Trade-offs and decisions

| Decision | Why | Cost |
| --- | --- | --- |
| Postgres row locks as the source of truth | Correctness comes from the database, not from application code or a distributed lock that could be wrong | One write primary per inventory partition (see scaling) |
| One row per ticket + `SKIP LOCKED` | No single hot row; buyers do not queue; ready for assigned seats | More rows than a counter; availability is a `COUNT` (cheap with the index, and cacheable) |
| Hold, then charge, then settle | No locks held during slow external calls; crash-safe because holds expire | Two transactions instead of one; one extra edge case (expired hold) to handle |
| Expired holds counted as available in queries | No sweeper job needed for correctness | Abandoned bookings stay `pending` in the table. A periodic job should mark them `expired` for tidy reporting |
| `SKIP LOCKED` may report "sold out" early | Throughput under contention | If the last 3 tickets are held by a checkout that later fails, a buyer can be told "sold out" a moment too early. They can retry and succeed. I think this is better than making buyers wait on locks |
| Simulated payment inside the request | Keeps the demo simple, and the user gets one clear answer | With a real provider I would return `pending` right away and confirm through a webhook (see below) |
| Idempotency key scoped per user | Keys from different users cannot collide | A retry with the same key but a different body returns the original booking. A stricter API would store a hash of the request and reject a mismatch with `422` |
| Max 10 tickets per tier per order | Limits bots and scalpers in a simple way | A real system would also limit per user per event |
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

- Return `pending` and confirm the payment via a webhook, plus a job to mark expired `pending` bookings.
- Store a hash of the request with each idempotency key and reject reuse with a different body.
- Per-user purchase limits per event, and rate limiting.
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
frontend/
  src/
    components/    tier cards, order summary, booking result, booking history
    api.ts         typed API client
docker-compose.yml
```
