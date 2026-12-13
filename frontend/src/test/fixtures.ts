import type { Tier } from '../types';

export const tiers: Tier[] = [
  { code: 'VIP', name: 'VIP', priceCents: 100_00, capacity: 100, available: 3 },
  { code: 'FRONT_ROW', name: 'Front Row', priceCents: 50_00, capacity: 200, available: 200 },
  { code: 'GA', name: 'General Admission', priceCents: 10_00, capacity: 1000, available: 0 },
];
