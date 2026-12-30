import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDatabaseAdapter } from '../db/index.js';
import { sendError } from '../core/http.js';
import { createRequestLogger } from '../core/logger.js';

const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;

interface AuthenticatedRequest extends Request {
  userId?: string;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = canonicalizeValue(obj[key]);
  }
  return sorted;
}

function computeRequestHash(method: string, path: string, body: unknown): string {
  const payload = JSON.stringify({
    method: method.toUpperCase(),
    path,
    body: canonicalizeValue(body ?? {}),
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Durable database-backed idempotency middleware for balance-changing mutations.
 * Activated whenever the client sends an `Idempotency-Key` (or `X-Idempotency-Key`) header.
 */
export async function idempotencyMiddleware(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<Response | void> {
  const rawHeader = req.headers['idempotency-key'] ?? req.headers['x-idempotency-key'];
  if (!rawHeader) {
    return next();
  }

  const key = Array.isArray(rawHeader) ? rawHeader[0]?.trim() : String(rawHeader).trim();
  if (!key || !IDEMPOTENCY_KEY_REGEX.test(key)) {
    return sendError(
      res,
      400,
      'INVALID_IDEMPOTENCY_KEY',
      'Idempotency-Key header must be 8–128 characters using letters, digits, ".", "_", ":", or "-".'
    );
  }

  const userId = req.userId;
  if (!userId) {
    return sendError(
      res,
      401,
      'UNAUTHORIZED',
      'Authentication is required for idempotent requests.'
    );
  }

  const reqPath = req.baseUrl + req.path;
  const requestHash = computeRequestHash(req.method, reqPath, req.body);
  const adapter = getDatabaseAdapter();
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'idem'), 'idempotency');

  try {
    const claim = await adapter.claimIdempotencyKey({
      userId,
      key,
      method: req.method.toUpperCase(),
      path: reqPath,
      requestHash,
    });

    if (claim.status === 'REPLAY') {
      res.setHeader('Idempotency-Key', key);
      res.setHeader('Idempotent-Replayed', 'true');
      try {
        return res.status(claim.statusCode).json(JSON.parse(claim.responseBody));
      } catch {
        return res.status(claim.statusCode).send(claim.responseBody);
      }
    }

    if (claim.status === 'CONFLICT_MISMATCH') {
      return sendError(
        res,
        409,
        'IDEMPOTENCY_KEY_REUSE_MISMATCH',
        'This Idempotency-Key was already used with a different request payload.'
      );
    }

    if (claim.status === 'IN_PROGRESS') {
      return sendError(
        res,
        409,
        'IDEMPOTENCY_IN_PROGRESS',
        'A request with this Idempotency-Key is currently being processed. Please retry shortly.'
      );
    }

    // Intercept res.json so the completed response is durably stored before/as it finishes
    const originalJson = res.json.bind(res);
    let finalized = false;

    const finalize = (statusCode: number, bodyText: string) => {
      if (finalized) return;
      finalized = true;
      if (statusCode >= 500) {
        adapter.releaseIdempotencyKey(userId, key).catch((err) => {
          reqLogger.warn('Failed to release idempotency key after 5xx', { err });
        });
      } else {
        adapter
          .completeIdempotencyKey({
            userId,
            key,
            statusCode,
            responseBody: bodyText,
          })
          .catch((err) => {
            reqLogger.warn('Failed to store completed idempotency response', { err });
          });
      }
    };

    res.setHeader('Idempotency-Key', key);

    res.json = ((body: unknown) => {
      const serialized = JSON.stringify(body);
      const statusCode = res.statusCode || 200;
      if (statusCode < 500) {
        // Persist synchronously-awaited before flushing response to prevent immediate retry races
        finalized = true;
        adapter
          .completeIdempotencyKey({
            userId,
            key,
            statusCode,
            responseBody: serialized,
          })
          .then(() => originalJson(body))
          .catch((err) => {
            reqLogger.warn('Idempotency completion write error', { err });
            originalJson(body);
          });
        return res;
      }
      finalize(statusCode, serialized);
      return originalJson(body);
    }) as Response['json'];

    res.on('close', () => {
      if (!finalized) {
        finalized = true;
        adapter.releaseIdempotencyKey(userId, key).catch(() => {});
      }
    });

    return next();
  } catch (err) {
    reqLogger.error('Idempotency middleware database failure', { err });
    return sendError(
      res,
      503,
      'IDEMPOTENCY_STORAGE_UNAVAILABLE',
      'Unable to verify request idempotency due to a database service error.'
    );
  }
}
