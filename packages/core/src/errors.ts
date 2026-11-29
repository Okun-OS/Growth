export type ErrorCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'validation'
  | 'conflict'
  | 'approval_required'
  | 'cost_limit'
  | 'precondition_failed'
  | 'rate_limited'
  | 'external_error'
  | 'not_configured'
  | 'internal';

const HTTP_STATUS: Record<ErrorCode, number> = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  validation: 422,
  conflict: 409,
  approval_required: 409,
  cost_limit: 402,
  precondition_failed: 412,
  rate_limited: 429,
  external_error: 502,
  not_configured: 501,
  internal: 500,
};

/** Fachlicher Fehler mit verständlicher deutscher Meldung für Nutzer und Growth AI. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details?: unknown;
  readonly httpStatus: number;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
    this.httpStatus = HTTP_STATUS[code];
  }
}

export const notFound = (what: string) => new AppError('not_found', `${what} wurde nicht gefunden.`);
export const forbidden = (message = 'Dafür fehlen dir die Berechtigungen.') => new AppError('forbidden', message);
export const conflict = (message: string, details?: unknown) => new AppError('conflict', message, details);
export const invalid = (message: string, details?: unknown) => new AppError('validation', message, details);
export const precondition = (message: string, details?: unknown) => new AppError('precondition_failed', message, details);

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}

/** Postgres-Unique-Verletzung erkennen (z. B. Idempotenz, Dubletten). */
export function isUniqueViolation(e: unknown, constraint?: string): boolean {
  const err = e as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const code = err?.code ?? err?.cause?.code;
  const name = err?.constraint ?? err?.cause?.constraint;
  return code === '23505' && (!constraint || name === constraint);
}

export function isExclusionViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return (err?.code ?? err?.cause?.code) === '23P01';
}
