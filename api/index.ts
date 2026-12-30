import crypto from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import app, { initDb } from '../server.js';
import { logger } from '../server/core/logger.js';

export interface VercelRequest extends IncomingMessage {
  query: Record<string, string | string[] | undefined>;
  cookies?: Record<string, string>;
  body: unknown;
}

export interface VercelResponse extends ServerResponse {
  status(statusCode: number): VercelResponse;
  json(body: unknown): VercelResponse;
  send(body: unknown): VercelResponse;
}

let initPromise: Promise<void> | null = null;

async function ensureInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = initDb().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const incomingId =
    typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
  const correlationId = /^[A-Za-z0-9._-]{8,64}$/.test(incomingId)
    ? incomingId
    : crypto.randomUUID();
  res.setHeader('X-Request-Id', correlationId);

  // 1. Fast-path liveness check (does not require persistent database connectivity)
  const isLivenessProbe =
    req.url === '/api/live' ||
    req.url === '/live' ||
    req.url?.startsWith('/api/live?') ||
    req.headers['x-forwarded-uri'] === '/api/live' ||
    (req.query && (req.query.__path === 'live' || req.query.__path === 'health/live'));

  if (isLivenessProbe) {
    res.setHeader('Content-Type', 'application/json');
    return res.status(200).json({
      status: 'ok',
      service: 'aegis-finance-api',
      probe: 'liveness',
      correlationId,
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    });
  }

  // 2. Ensure durable database is connected & migrated
  try {
    await ensureInitialized();
  } catch (err: unknown) {
    logger.error('Vercel serverless durable database initialization failed', {
      correlationId,
      err,
    });
    res.setHeader('Content-Type', 'application/json');
    return res.status(503).json({
      success: false,
      error: 'Database Service Unavailable',
      message:
        'Persistent database initialization failed. Please ensure DATABASE_URL is configured and reachable in Vercel settings.',
      code: 'DATABASE_INITIALIZATION_FAILED',
      correlationId,
      timestamp: new Date().toISOString(),
    });
  }

  // 3. Mark req._body = true if @vercel/node already parsed the request body
  if (req.body && typeof req.body === 'object') {
    (req as VercelRequest & { _body?: boolean })._body = true;
  } else if (typeof req.body === 'string' && req.body.trim().startsWith('{')) {
    try {
      req.body = JSON.parse(req.body);
      (req as VercelRequest & { _body?: boolean })._body = true;
    } catch {
      // let Express JSON parser emit 400 MALFORMED_JSON
    }
  }

  let targetUrl = req.url || '/';

  if (req.query && req.query.__path) {
    const rawPath = Array.isArray(req.query.__path)
      ? req.query.__path.join('/')
      : String(req.query.__path);
    const cleanPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    targetUrl = cleanPath.startsWith('/api') ? cleanPath : `/api${cleanPath}`;

    try {
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      parsedUrl.searchParams.delete('__path');
      const search = parsedUrl.searchParams.toString();
      if (search) {
        targetUrl += `?${search}`;
      }
    } catch {
      // keep clean targetUrl
    }
  } else if (typeof req.headers['x-forwarded-uri'] === 'string') {
    const forwardedUri = req.headers['x-forwarded-uri'];
    if (forwardedUri !== '/api/index' && !forwardedUri.startsWith('/api/index?')) {
      targetUrl = forwardedUri;
    }
  } else if (typeof req.headers['x-vercel-matched-path'] === 'string') {
    const matchedPath = req.headers['x-vercel-matched-path'];
    if (matchedPath !== '/api/index' && !matchedPath.startsWith('/api/index?')) {
      targetUrl = matchedPath;
    }
  }

  req.url = targetUrl;

  try {
    return (app as unknown as (r: VercelRequest, s: VercelResponse) => unknown)(req, res);
  } catch (handlerErr: unknown) {
    logger.error('Vercel serverless unhandled handler exception', {
      correlationId,
      err: handlerErr,
    });
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'application/json');
      return res.status(500).json({
        success: false,
        error: 'An internal server error occurred while processing the request.',
        code: 'INTERNAL_SERVER_ERROR',
        correlationId,
        timestamp: new Date().toISOString(),
      });
    }
  }
}
