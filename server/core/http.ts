import { Response } from 'express';

export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: unknown;
}

export interface ApiErrorEnvelope {
  success: false;
  error: ApiErrorPayload;
  code: string;
  message: string;
  correlationId?: string;
  timestamp: string;
}

export function getResponseCorrelationId(res: Response): string | undefined {
  const fromLocals = res.locals?.correlationId;
  if (typeof fromLocals === 'string' && fromLocals.length > 0) return fromLocals;
  const fromHeader = res.getHeader?.('X-Request-Id');
  return typeof fromHeader === 'string' ? fromHeader : undefined;
}

export function sendSuccess<T extends Record<string, unknown>>(
  res: Response,
  statusCode: number,
  data: T,
  message?: string,
  meta?: Record<string, unknown>
): Response {
  const correlationId = getResponseCorrelationId(res);
  return res.status(statusCode).json({
    success: true,
    ...(message ? { message } : {}),
    ...(meta ? { meta } : {}),
    ...(correlationId ? { correlationId } : {}),
    data,
    ...data,
  });
}

export function sendError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  details?: unknown
): Response {
  const correlationId = getResponseCorrelationId(res);
  const envelope: ApiErrorEnvelope = {
    success: false,
    code,
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
    message,
    ...(correlationId ? { correlationId } : {}),
    timestamp: new Date().toISOString(),
  };
  return res.status(statusCode).json(envelope);
}

export const SUPPORTED_CURRENCIES = new Set([
  'INR',
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'AUD',
  'CAD',
  'SGD',
  'AED',
  'CHF',
  'CNY',
]);

export function parsePositiveAmount(
  val: unknown,
  fieldName = 'Amount'
): { value: number; error?: string } {
  if (val === undefined || val === null || val === '') {
    return { value: 0, error: `${fieldName} is required.` };
  }
  const num = Number(val);
  if (isNaN(num)) {
    return { value: 0, error: `${fieldName} must be a valid number.` };
  }
  if (num <= 0) {
    return { value: 0, error: `${fieldName} must be a positive number greater than zero.` };
  }
  if (!isFinite(num)) {
    return { value: 0, error: `${fieldName} must be a finite number.` };
  }
  return { value: Math.round(num * 100) / 100 };
}

export function parseNonNegativeAmount(
  val: unknown,
  fieldName = 'Amount'
): { value: number; error?: string } {
  if (val === undefined || val === null || val === '') {
    return { value: 0, error: `${fieldName} is required.` };
  }
  const num = Number(val);
  if (isNaN(num)) {
    return { value: 0, error: `${fieldName} must be a valid number.` };
  }
  if (num < 0) {
    return { value: 0, error: `${fieldName} cannot be negative.` };
  }
  if (!isFinite(num)) {
    return { value: 0, error: `${fieldName} must be a finite number.` };
  }
  return { value: Math.round(num * 100) / 100 };
}

export function isValidIsoDate(str: unknown): boolean {
  if (typeof str !== 'string') return false;
  const regex = /^\d{4}-\d{2}-\d{2}(?:T.*)?$/;
  if (!regex.test(str)) return false;
  const d = new Date(str);
  return !isNaN(d.getTime());
}

export function parsePaginationParams(
  query: Record<string, unknown>,
  defaultLimit = 15,
  maxLimit = 100
): { page: number; limit: number; offset: number } {
  let page = parseInt(String(query.page || '1'), 10);
  let limit = parseInt(String(query.limit || defaultLimit), 10);

  if (isNaN(page) || page < 1) page = 1;
  if (isNaN(limit) || limit < 1) limit = defaultLimit;
  if (limit > maxLimit) limit = maxLimit;

  const offset = (page - 1) * limit;
  return { page, limit, offset };
}
