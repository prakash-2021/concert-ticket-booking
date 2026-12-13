import type { Booking, Cart, Tier } from './types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init.headers },
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(
      response.status,
      body.error?.code ?? 'UNKNOWN',
      body.error?.message ?? `Request failed with status ${response.status}.`,
    );
  }
  return body as T;
}

export async function fetchTiers(): Promise<Tier[]> {
  const { tiers } = await request<{ tiers: Tier[] }>('/api/tiers');
  return tiers;
}

export async function fetchMyBookings(userId: string): Promise<Booking[]> {
  const { bookings } = await request<{ bookings: Booking[] }>('/api/bookings', {
    headers: { 'X-User-Id': userId },
  });
  return bookings;
}

export async function createBooking(params: {
  userId: string;
  idempotencyKey: string;
  cart: Cart;
  simulatePaymentFailure: boolean;
}): Promise<Booking> {
  const items = Object.entries(params.cart)
    .filter(([, quantity]) => quantity > 0)
    .map(([tierCode, quantity]) => ({ tierCode, quantity }));

  const { booking } = await request<{ booking: Booking }>('/api/bookings', {
    method: 'POST',
    headers: {
      'X-User-Id': params.userId,
      'Idempotency-Key': params.idempotencyKey,
    },
    body: JSON.stringify({ items, simulatePaymentFailure: params.simulatePaymentFailure }),
  });
  return booking;
}

export interface AvailableTicketsPage {
  total: number;
  tickets: { id: number; label: string }[];
}

export function fetchAvailableTickets(
  tierCode: string,
  limit: number,
  offset = 0,
): Promise<AvailableTicketsPage> {
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  return request<AvailableTicketsPage>(`/api/tiers/${encodeURIComponent(tierCode)}/tickets?${query}`);
}
