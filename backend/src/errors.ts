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
