export interface Tier {
  code: string;
  name: string;
  priceCents: number;
  capacity: number;
  available: number;
}

export type BookingStatus = 'pending' | 'confirmed' | 'failed';

export interface Booking {
  id: string;
  status: BookingStatus;
  totalCents: number;
  failureReason: string | null;
  items: { tierCode: string; tierName: string; quantity: number; unitPriceCents: number }[];
  tickets: string[];
  createdAt: string;
}

export type Cart = Record<string, number>;
