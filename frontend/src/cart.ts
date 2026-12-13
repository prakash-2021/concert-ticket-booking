import type { Cart, Tier } from './types';

/**
 * Lowers any quantity that is now more than the tickets left in its tier.
 * Returns the names of the tiers that changed, so the UI can tell the user.
 */
export function fitCartToAvailability(cart: Cart, tiers: Tier[]): { cart: Cart; adjusted: string[] } {
  const next: Cart = { ...cart };
  const adjusted: string[] = [];

  for (const tier of tiers) {
    const wanted = cart[tier.code] ?? 0;
    if (wanted > tier.available) {
      next[tier.code] = tier.available;
      adjusted.push(tier.name);
    }
  }

  return { cart: adjusted.length > 0 ? next : cart, adjusted };
}

export function cartTotalCents(cart: Cart, tiers: Tier[]): number {
  return tiers.reduce((sum, tier) => sum + (cart[tier.code] ?? 0) * tier.priceCents, 0);
}
