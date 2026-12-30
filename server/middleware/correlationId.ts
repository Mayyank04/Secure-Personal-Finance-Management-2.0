import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { createRequestLogger, redactString } from '../core/logger.js';

const CORRELATION_ID_REGEX = /^[A-Za-z0-9._-]{8,64}$/;

export function correlationIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming =
    (typeof req.headers['x-request-id'] === 'string' && req.headers['x-request-id'].trim()) ||
    (typeof req.headers['x-correlation-id'] === 'string' &&
      req.headers['x-correlation-id'].trim()) ||
    '';

  const correlationId = CORRELATION_ID_REGEX.test(incoming) ? incoming : crypto.randomUUID();
  const startTime = Date.now();

  (req as Request & { correlationId?: string }).correlationId = correlationId;
  res.locals.correlationId = correlationId;
  res.setHeader('X-Request-Id', correlationId);

  const reqLogger = createRequestLogger(correlationId, 'http');

  res.on('finish', () => {
    const durationMs = Date.now() - startTime;
    const rawPath = req.originalUrl || req.url || '/';
    const safePath = redactString(rawPath);
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    reqLogger[level]('HTTP request completed', {
      method: req.method,
      path: safePath,
      statusCode: res.statusCode,
      durationMs,
      userId: (req as Request & { userId?: string }).userId,
    });
  });

  next();
}
