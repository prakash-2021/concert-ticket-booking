import { describe, expect, it } from 'vitest';
import { cartTotalCents, fitCartToAvailability } from './cart';
import { tiers } from './test/fixtures';

describe('cartTotalCents', () => {
  it('adds up every tier in the cart', () => {
    expect(cartTotalCents({ VIP: 2, FRONT_ROW: 1, GA: 3 }, tiers)).toBe(2 * 100_00 + 50_00 + 3 * 10_00);
  });

  it('is zero for an empty cart', () => {
    expect(cartTotalCents({}, tiers)).toBe(0);
  });
});

describe('fitCartToAvailability', () => {
  it('lowers quantities that are more than what is left', () => {
    const result = fitCartToAvailability({ VIP: 5, FRONT_ROW: 2 }, tiers);
    expect(result.cart).toEqual({ VIP: 3, FRONT_ROW: 2 });
    expect(result.adjusted).toEqual(['VIP']);
  });

  it('returns the same cart object when nothing changes', () => {
    const cart = { VIP: 1 };
    expect(fitCartToAvailability(cart, tiers).cart).toBe(cart);
  });
});
