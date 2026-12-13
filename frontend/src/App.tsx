import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, createBooking, fetchMyBookings, fetchTiers } from './api';
import { BookingResult, type Outcome } from './components/BookingResult';
import { MyBookings } from './components/MyBookings';
import { OrderSummary } from './components/OrderSummary';
import { TierCard } from './components/TierCard';
import { fitCartToAvailability } from './cart';
import { concert } from './event';
import { formatLocalEventTime } from './format';
import { loadUserId, switchUser } from './mockUser';
import type { Booking, Cart, Tier } from './types';

const AVAILABILITY_REFRESH_MS = 5000;

export function App() {
  const [userId, setUserId] = useState(loadUserId);
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cart, setCart] = useState<Cart>({});
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [cartNotice, setCartNotice] = useState<string | null>(null);

  // One key per checkout attempt. If the request is lost on the network and the
  // user clicks again, the same key is sent, so they can never be charged twice.
  const idempotencyKey = useRef<string | null>(null);

  const refreshTiers = useCallback(async () => {
    try {
      setTiers(await fetchTiers());
      setLoadError(null);
    } catch {
      setLoadError('Could not load ticket availability. Retrying…');
    }
  }, []);

  const refreshBookings = useCallback(async () => {
    try {
      setBookings(await fetchMyBookings(userId));
    } catch {
      // Not critical for buying tickets; the list will refresh after the next booking.
    }
  }, [userId]);

  useEffect(() => {
    refreshTiers();
    const timer = setInterval(refreshTiers, AVAILABILITY_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refreshTiers]);

  useEffect(() => {
    refreshBookings();
  }, [refreshBookings]);

  useEffect(() => {
    const { cart: fitted, adjusted } = fitCartToAvailability(cart, tiers);
    if (adjusted.length > 0) {
      setCart(fitted);
      setCartNotice(`Fewer ${adjusted.join(' and ')} tickets are left now, so we lowered your quantity.`);
    }
  }, [cart, tiers]);

  function updateQuantity(tierCode: string, quantity: number) {
    idempotencyKey.current = null;
    setCartNotice(null);
    setCart((current) => ({ ...current, [tierCode]: Math.max(0, quantity) }));
  }

  async function handleSubmit() {
    idempotencyKey.current ??= crypto.randomUUID();
    setSubmitting(true);
    setOutcome(null);

    try {
      const booking = await createBooking({
        userId,
        idempotencyKey: idempotencyKey.current,
        cart,
        simulatePaymentFailure: simulateFailure,
      });
      idempotencyKey.current = null;
      setOutcome({ kind: 'booking', booking });
      if (booking.status === 'confirmed') setCart({});
    } catch (error) {
      const serverAnswered = error instanceof ApiError && error.status < 500;
      if (serverAnswered) idempotencyKey.current = null;

      setOutcome({
        kind: 'error',
        message:
          error instanceof ApiError
            ? error.message
            : 'Network problem. Please try again — you will not be charged twice.',
      });
    } finally {
      setSubmitting(false);
      refreshTiers();
      refreshBookings();
    }
  }

  function handleSwitchUser() {
    setUserId(switchUser());
    setCart({});
    setOutcome(null);
    idempotencyKey.current = null;
  }

  return (
    <div className="page">
      <header className="topbar">
        <span className="brand">TicketDesk</span>
        <div className="user">
          <span className="muted">Signed in as</span> <code>{userId}</code>
          <button type="button" className="button-link" onClick={handleSwitchUser}>
            Switch user
          </button>
        </div>
      </header>

      <section className="hero">
        <p className="eyebrow">Live in concert</p>
        <h1>{concert.name}</h1>
        <p className="muted">
          {concert.venue} · {concert.venueTimeLabel}
          <br />
          Your local time: {formatLocalEventTime(concert.startsAt)} · All prices in USD
        </p>
      </section>

      {outcome && <BookingResult outcome={outcome} onDismiss={() => setOutcome(null)} />}
      {loadError && <div className="banner banner--info">{loadError}</div>}

      <main className="layout">
        <section>
          <h2>Tickets</h2>
          <div className="tier-grid">
            {tiers.map((tier) => (
              <TierCard
                key={tier.code}
                tier={tier}
                quantity={cart[tier.code] ?? 0}
                onChange={(quantity) => updateQuantity(tier.code, quantity)}
                disabled={submitting}
              />
            ))}
          </div>
        </section>

        <OrderSummary
          tiers={tiers}
          cart={cart}
          notice={cartNotice}
          submitting={submitting}
          simulateFailure={simulateFailure}
          onSimulateFailureChange={setSimulateFailure}
          onSubmit={handleSubmit}
        />
      </main>

      <MyBookings bookings={bookings} />
    </div>
  );
}
