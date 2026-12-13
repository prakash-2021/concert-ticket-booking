import type { ReactNode } from 'react';
import { formatPrice } from '../format';
import type { Booking } from '../types';

export type Outcome = { kind: 'booking'; booking: Booking } | { kind: 'error'; message: string };

interface Props {
  outcome: Outcome;
  onDismiss: () => void;
}

export function BookingResult({ outcome, onDismiss }: Props) {
  if (outcome.kind === 'error') {
    return (
      <Banner tone="error" title="We couldn't complete your booking" onDismiss={onDismiss}>
        <p>{outcome.message}</p>
      </Banner>
    );
  }

  const { booking } = outcome;

  if (booking.status === 'confirmed') {
    return (
      <Banner tone="success" title="You're going! Booking confirmed." onDismiss={onDismiss}>
        <p>
          {booking.tickets.length} ticket(s) · {formatPrice(booking.totalCents)} · Ref{' '}
          <code>{booking.id.slice(0, 8)}</code>
        </p>
        <div className="ticket-labels">
          {booking.tickets.map((label) => (
            <span key={label} className="chip">
              {label}
            </span>
          ))}
        </div>
      </Banner>
    );
  }

  if (booking.status === 'failed') {
    return (
      <Banner tone="error" title="Payment failed" onDismiss={onDismiss}>
        <p>{booking.failureReason ?? 'Your payment could not be processed.'} Your tickets were released.</p>
      </Banner>
    );
  }

  return (
    <Banner tone="info" title="Your booking is still processing" onDismiss={onDismiss}>
      <p>Check “Your bookings” below in a moment.</p>
    </Banner>
  );
}

function Banner({
  tone,
  title,
  children,
  onDismiss,
}: {
  tone: 'success' | 'error' | 'info';
  title: string;
  children: ReactNode;
  onDismiss: () => void;
}) {
  return (
    <div className={`banner banner--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <div>
        <strong>{title}</strong>
        {children}
      </div>
      <button type="button" className="banner__close" onClick={onDismiss} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
