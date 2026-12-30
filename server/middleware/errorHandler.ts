import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { AppError, RateLimitError } from '../core/errors.js';
import { sendError } from '../core/http.js';
import { createRequestLogger } from '../core/logger.js';

export function notFoundApiHandler(req: Request, res: Response): Response {
  return sendError(
    res,
    404,
    'API_ROUTE_NOT_FOUND',
    `API endpoint ${req.method} ${req.path} does not exist.`
  );
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction
): Response | void {
  if (res.headersSent) {
    return next(err);
  }

  const correlationId = (res.locals?.correlationId as string) || 'unknown';
  const reqLogger = createRequestLogger(correlationId, 'errorHandler');

  if (err instanceof AppError) {
    if (err instanceof RateLimitError && err.retryAfterSeconds) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
    }
    if (err.statusCode >= 500) {
      reqLogger.error(err.message, { code: err.code, statusCode: err.statusCode, err });
    } else {
      reqLogger.warn(err.message, { code: err.code, statusCode: err.statusCode });
    }
    return sendError(res, err.statusCode, err.code, err.message, err.details);
  }

  if (err instanceof ZodError) {
    const fields = err.issues.map((i) => ({
      field: i.path.map(String).join('.') || 'root',
      message: i.message,
    }));
    reqLogger.warn('Request schema validation failed', { fields });
    return sendError(
      res,
      400,
      'VALIDATION_ERROR',
      fields[0]?.message || 'Request validation failed.',
      { fields }
    );
  }

  const bodyParseErr = err as { type?: string; status?: number; message?: string };
  if (
    bodyParseErr?.type === 'entity.parse.failed' ||
    (err instanceof SyntaxError && bodyParseErr?.status === 400)
  ) {
    reqLogger.warn('Malformed JSON request body');
    return sendError(res, 400, 'MALFORMED_JSON', 'Request body contains malformed JSON.');
  }

  if (bodyParseErr?.type === 'entity.too.large' || bodyParseErr?.status === 413) {
    reqLogger.warn('Request payload exceeded size limit');
    return sendError(
      res,
      413,
      'PAYLOAD_TOO_LARGE',
      'Request payload exceeds the maximum allowed size.'
    );
  }

  reqLogger.error('Unhandled server exception', { err });
  return sendError(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    'An unexpected internal server error occurred. Please try again.'
  );
}
