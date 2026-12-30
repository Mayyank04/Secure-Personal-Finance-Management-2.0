export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly isOperational: boolean;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: unknown,
    isOperational = true
  ) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = isOperational;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown, code = 'VALIDATION_ERROR') {
    super(400, code, message, details);
  }
}

export class AuthenticationError extends AppError {
  constructor(message = 'Unauthorized: Authentication required.', code = 'UNAUTHORIZED') {
    super(401, code, message);
  }
}

export class AuthorizationError extends AppError {
  constructor(message = 'Forbidden: Insufficient permissions.', code = 'FORBIDDEN') {
    super(403, code, message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Requested resource was not found.', code = 'NOT_FOUND') {
    super(404, code, message);
  }
}

export class ConflictError extends AppError {
  constructor(message: string, code = 'CONFLICT', details?: unknown) {
    super(409, code, message, details);
  }
}

export class RateLimitError extends AppError {
  public readonly retryAfterSeconds?: number;

  constructor(message: string, retryAfterSeconds?: number, code = 'RATE_LIMIT_EXCEEDED') {
    super(429, code, message, retryAfterSeconds ? { retryAfterSeconds } : undefined);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(
    message = 'Service temporarily unavailable. Please try again shortly.',
    code = 'SERVICE_UNAVAILABLE',
    details?: unknown
  ) {
    super(503, code, message, details);
  }
}
