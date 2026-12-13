import { useState } from 'react';
import { formatPrice } from '../format';
import type { Tier } from '../types';
import { AvailableTickets } from './AvailableTickets';

export const MAX_PER_TIER = 10;

interface Props {
  tier: Tier;
  quantity: number;
  onChange: (quantity: number) => void;
  disabled?: boolean;
}

export function TierCard({ tier, quantity, onChange, disabled }: Props) {
  const [showTickets, setShowTickets] = useState(false);

  const soldOut = tier.available === 0;
  const maxSelectable = Math.min(MAX_PER_TIER, tier.available);
  const percentLeft = tier.capacity === 0 ? 0 : (tier.available / tier.capacity) * 100;

  return (
    <article className={`tier-card ${soldOut ? 'tier-card--sold-out' : ''}`}>
      <header className="tier-card__header">
        <h3>{tier.name}</h3>
        <span className="tier-card__price">{formatPrice(tier.priceCents)}</span>
      </header>

      <div className="tier-card__availability">
        <div className="meter" aria-hidden>
          <div className="meter__fill" style={{ width: `${percentLeft}%` }} />
        </div>
        <span>{soldOut ? 'Sold out' : `${tier.available} of ${tier.capacity} left`}</span>
        <button
          type="button"
          className="button-link"
          onClick={() => setShowTickets(!showTickets)}
          aria-expanded={showTickets}
        >
          {showTickets ? 'Hide tickets' : 'View tickets'}
        </button>
      </div>

      <div className="stepper" aria-label={`${tier.name} quantity`}>
        <button
          type="button"
          onClick={() => onChange(quantity - 1)}
          disabled={disabled || quantity === 0}
          aria-label={`Remove one ${tier.name} ticket`}
        >
          −
        </button>
        <span className="stepper__value" data-testid={`quantity-${tier.code}`}>
          {quantity}
        </span>
        <button
          type="button"
          onClick={() => onChange(quantity + 1)}
          disabled={disabled || quantity >= maxSelectable}
          aria-label={`Add one ${tier.name} ticket`}
        >
          +
        </button>
      </div>

      {showTickets && (
        <div className="tier-card__tickets">
          <AvailableTickets tierCode={tier.code} availableCount={tier.available} />
        </div>
      )}
    </article>
  );
}
