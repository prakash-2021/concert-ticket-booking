import { cartTotalCents } from '../cart';
import { formatPrice } from '../format';
import type { Cart, Tier } from '../types';
import { MAX_PER_TIER } from './TierCard';

interface Props {
  tiers: Tier[];
  cart: Cart;
  notice?: string | null;
  submitting: boolean;
  simulateFailure: boolean;
  onSimulateFailureChange: (value: boolean) => void;
  onSubmit: () => void;
}

export function OrderSummary({
  tiers,
  cart,
  notice,
  submitting,
  simulateFailure,
  onSimulateFailureChange,
  onSubmit,
}: Props) {
  const lines = tiers
    .filter((tier) => (cart[tier.code] ?? 0) > 0)
    .map((tier) => ({ tier, quantity: cart[tier.code] }));
  const totalCents = cartTotalCents(cart, tiers);

  return (
    <aside className="panel summary">
      <h2>Your order</h2>

      {lines.length === 0 ? (
        <p className="muted">Choose tickets to get started.</p>
      ) : (
        <ul className="summary__lines">
          {lines.map(({ tier, quantity }) => (
            <li key={tier.code}>
              <span>
                {quantity} × {tier.name}
              </span>
              <span>{formatPrice(quantity * tier.priceCents)}</span>
            </li>
          ))}
        </ul>
      )}

      {notice && (
        <p className="cart-notice" role="status">
          {notice}
        </p>
      )}

      <div className="summary__total">
        <span>Total</span>
        <strong>{formatPrice(totalCents)}</strong>
      </div>

      <p className="summary__limit">Limit {MAX_PER_TIER} tickets per tier per person.</p>

      <label className="checkbox">
        <input
          type="checkbox"
          checked={simulateFailure}
          onChange={(event) => onSimulateFailureChange(event.target.checked)}
          disabled={submitting}
        />
        Simulate a declined payment
      </label>

      <button
        type="button"
        className="button-primary"
        onClick={onSubmit}
        disabled={submitting || lines.length === 0}
      >
        {submitting ? 'Processing…' : `Pay ${formatPrice(totalCents)}`}
      </button>
    </aside>
  );
}
