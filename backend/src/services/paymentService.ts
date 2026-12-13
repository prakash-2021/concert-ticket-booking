import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../config.js';

export type PaymentResult =
  | { ok: true; reference: string }
  | { ok: false; reason: string };

export interface ChargeRequest {
  bookingId: string;
  amountCents: number;
  forceFailure?: boolean;
}

/** Stand-in for a real payment provider. */
export const paymentService = {
  async charge(request: ChargeRequest): Promise<PaymentResult> {
    await sleep(config.paymentLatencyMs);

    const declined = request.forceFailure || Math.random() < config.paymentFailureRate;
    if (declined) {
      return { ok: false, reason: 'Payment was declined by the card issuer.' };
    }
    return { ok: true, reference: `pay_${randomUUID()}` };
  },

  async refund(reference: string): Promise<void> {
    await sleep(config.paymentLatencyMs);
    console.info(`Refunded payment ${reference}`);
  },
};
