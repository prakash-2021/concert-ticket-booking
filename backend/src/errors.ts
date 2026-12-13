export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(400, 'VALIDATION_ERROR', message, details);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string) {
    super(404, 'NOT_FOUND', message);
  }
}

export class SoldOutError extends AppError {
  constructor(tierCode: string, requested: number, available: number) {
    super(
      409,
      'SOLD_OUT',
      `Only ${available} ${tierCode} ticket(s) left, but ${requested} were requested.`,
      { tierCode, requested, available },
    );
  }
}

export class PurchaseLimitError extends AppError {
  constructor(tierCode: string, limit: number, alreadyOwned: number) {
    super(
      409,
      'PURCHASE_LIMIT',
      `You can buy at most ${limit} ${tierCode} tickets in total. You already have ${alreadyOwned}.`,
      { tierCode, limit, alreadyOwned },
    );
  }
}

export class IdempotencyKeyReusedError extends AppError {
  constructor() {
    super(
      422,
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different order. Use a new key for a new order.',
    );
  }
}
