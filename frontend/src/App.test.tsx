import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { tiers } from './test/fixtures';
import type { Booking } from './types';

const confirmedBooking: Booking = {
  id: '6f1c0b9e-0c0e-4a51-9a1b-0e0a3c1d2f10',
  status: 'confirmed',
  totalCents: 100_00,
  failureReason: null,
  items: [{ tierCode: 'VIP', tierName: 'VIP', quantity: 1, unitPriceCents: 100_00 }],
  tickets: ['VIP-00001'],
  createdAt: new Date().toISOString(),
};

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

/** Fakes the API. `onBook` decides what each POST /api/bookings returns. */
function mockApi(onBook: (init: RequestInit) => Promise<Response>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input, init = {}) => {
    const url = String(input);
    if (url === '/api/tiers') return json({ tiers });
    if (url === '/api/bookings' && init.method === 'POST') return onBook(init);
    if (url === '/api/bookings') return json({ bookings: [] });
    return json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
  });
}

function idempotencyKeyOf(init: RequestInit): string {
  return (init.headers as Record<string, string>)['Idempotency-Key'];
}

describe('App', () => {
  it('books tickets and shows the confirmation', async () => {
    mockApi(() => json({ booking: confirmedBooking }, 201));
    render(<App />);

    await userEvent.click(await screen.findByLabelText('Add one VIP ticket'));
    await userEvent.click(screen.getByRole('button', { name: 'Pay $100.00' }));

    expect(await screen.findByText(/Booking confirmed/)).toBeTruthy();
    expect(screen.getByText('VIP-00001')).toBeTruthy();
  });

  it('reuses the idempotency key when retrying after a network error', async () => {
    const keys: string[] = [];
    let attempt = 0;
    mockApi((init) => {
      keys.push(idempotencyKeyOf(init));
      attempt += 1;
      return attempt === 1 ? Promise.reject(new TypeError('network down')) : json({ booking: confirmedBooking }, 201);
    });
    render(<App />);

    await userEvent.click(await screen.findByLabelText('Add one VIP ticket'));
    await userEvent.click(screen.getByRole('button', { name: 'Pay $100.00' }));
    expect(await screen.findByText(/you will not be charged twice/)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Pay $100.00' }));
    expect(await screen.findByText(/Booking confirmed/)).toBeTruthy();

    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('uses a new idempotency key for the next order after a definite answer', async () => {
    const keys: string[] = [];
    mockApi((init) => {
      keys.push(idempotencyKeyOf(init));
      return json({ error: { code: 'SOLD_OUT', message: 'Only 0 VIP ticket(s) left.' } }, 409);
    });
    render(<App />);

    await userEvent.click(await screen.findByLabelText('Add one VIP ticket'));
    await userEvent.click(screen.getByRole('button', { name: 'Pay $100.00' }));
    expect(await screen.findByText(/Only 0 VIP/)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Pay $100.00' }));
    await vi.waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[0]).not.toBe(keys[1]);
  });
});
