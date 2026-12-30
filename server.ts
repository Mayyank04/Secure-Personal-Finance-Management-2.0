import dotenv from 'dotenv';
if (process.env.NODE_ENV !== 'test') {
  dotenv.config();
}

import express from 'express';
import path from 'path';
import { getEnvConfig, validateProductionEnv, getSafeEnvSummary } from './server/config/env.js';
import { logger } from './server/core/logger.js';
import { db } from './server/db.js';
import { blockchainAdapter } from './server/blockchain.js';
import {
  persistentSqlite,
  getDatabaseAdapter,
  resolveDatabaseProvider,
} from './server/database.js';
import { correlationIdMiddleware } from './server/middleware/correlationId.js';
import {
  clientIpMiddleware,
  vercelBodyNormalizerMiddleware,
  corsMiddleware,
  securityHeadersMiddleware,
} from './server/middleware/securityHeaders.js';
import { csrfProtectionMiddleware } from './server/middleware/cookiesAndCsrf.js';
import { requestSafetyMiddleware } from './server/middleware/requestSafety.js';
import { authenticate, getSessionSecret } from './server/middleware/authenticate.js';
import { notFoundApiHandler, errorHandler } from './server/middleware/errorHandler.js';

import { healthController } from './server/controllers/healthController.js';
import { authController } from './server/controllers/authController.js';
import { dashboardAiController } from './server/controllers/dashboardAiController.js';
import { blockchainSecurityController } from './server/controllers/blockchainSecurityController.js';
import { privateFileController } from './server/controllers/privateFileController.js';
import { demoController } from './server/controllers/demoController.js';

import { accountsRouter } from './server/routes/accountsRoutes.js';
import { transactionsRouter } from './server/routes/transactionsRoutes.js';
import { budgetsRouter } from './server/routes/budgetsRoutes.js';
import { goalsRouter } from './server/routes/goalsRoutes.js';
import { sandboxRouter } from './server/routes/sandboxRoutes.js';
import { importRouter } from './server/routes/importRoutes.js';
import { receiptsRouter } from './server/routes/receiptsRoutes.js';
import { billsRouter } from './server/routes/billsRoutes.js';
import { subscriptionsRouter } from './server/routes/subscriptionsRoutes.js';
import { loansRouter } from './server/routes/loansRoutes.js';
import { calendarRouter } from './server/routes/calendarRoutes.js';
import { notificationsRouter } from './server/routes/notificationsRoutes.js';
import { reportsRouter } from './server/routes/reportsRoutes.js';
import { kycRouter } from './server/routes/kycRoutes.js';
import { openapiRouter } from './server/openapi.js';

export { getSessionSecret };

export const app = express();
const envConfig = getEnvConfig();
const PORT = envConfig.port;

// Disable framework fingerprint header and configure explicit proxy hop trust
app.disable('x-powered-by');
app.set('trust proxy', envConfig.trustProxyHops > 0 ? envConfig.trustProxyHops : false);

// Core request pipeline
app.use(correlationIdMiddleware);
app.use(clientIpMiddleware);
app.use(vercelBodyNormalizerMiddleware);

// Route-scoped higher payload limit ONLY for document/image/backup/import endpoints;
// strict 256kb default JSON limit everywhere else to prevent memory exhaustion DoS.
const largeJsonParser = express.json({ limit: '10mb' });
const defaultJsonParser = express.json({ limit: '256kb' });
const LARGE_PAYLOAD_PREFIXES = [
  '/api/receipts',
  '/api/receipt/scan',
  '/api/import',
  '/api/kyc',
  '/api/security/backup',
  '/api/transactions/import',
];
app.use((req, res, next) => {
  const targetPath = req.path || '';
  if (LARGE_PAYLOAD_PREFIXES.some((prefix) => targetPath.startsWith(prefix))) {
    return largeJsonParser(req, res, next);
  }
  return defaultJsonParser(req, res, next);
});
app.use(express.urlencoded({ extended: true, limit: '256kb' }));
app.use(requestSafetyMiddleware);

// Vercel serverless rewrite dispatcher
app.all(['/api/index', '/api/index.js'], (req, res, next) => {
  if (req.query && req.query.__path) {
    const rawPath = Array.isArray(req.query.__path)
      ? req.query.__path.join('/')
      : String(req.query.__path);
    const cleanPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    req.url = cleanPath.startsWith('/api') ? cleanPath : `/api${cleanPath}`;
    return (app as unknown as express.Application)(req, res, next);
  }
  return res.json({
    status: 'ok',
    service: 'aegis-finance-api',
    message: 'AegisFinance API serverless entrypoint active.',
    timestamp: new Date().toISOString(),
  });
});

app.use(corsMiddleware);
app.use(securityHeadersMiddleware);
app.use(csrfProtectionMiddleware);

// Health, readiness, liveness & exchange rate endpoints
app.use(healthController);

// OpenAPI & Swagger documentation
app.use('/api/docs', openapiRouter);

// Authentication, MFA & onboarding controller
app.use(authController);

// Domain resource routers (authenticated)
app.use('/api/transactions', authenticate, transactionsRouter);
app.use('/api/accounts', authenticate, accountsRouter);
app.use('/api/budgets', authenticate, budgetsRouter);
app.use('/api/goals', authenticate, goalsRouter);
app.use('/api/sandbox', authenticate, sandboxRouter);
app.use('/api/import', authenticate, importRouter);
app.use('/api/receipts', authenticate, receiptsRouter);
app.use('/api/bills', authenticate, billsRouter);
app.use('/api/subscriptions', authenticate, subscriptionsRouter);
app.use('/api/loans', authenticate, loansRouter);
app.use('/api/calendar', authenticate, calendarRouter);
app.use('/api/notifications', authenticate, notificationsRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/kyc', authenticate, kycRouter);

// Dashboard, AI intelligence, recurring & reporting controller
app.use(dashboardAiController);

// Security, sessions, privacy, encrypted backup & ledger audit controller
app.use(blockchainSecurityController);

// Private encrypted file vault & expiring download authorization controller
app.use(privateFileController);

// Isolated demo tamper/reset routes — completely omitted from production routing unless DEMO_MODE=true
if (!envConfig.isProduction || envConfig.demoMode) {
  app.use('/api/demo', demoController);
}

// Return structured JSON 404 for unknown /api/* routes before SPA fallback
app.use('/api', notFoundApiHandler);

// Centralized error handling middleware
app.use(errorHandler);

export async function initDb(): Promise<void> {
  const cfg = validateProductionEnv();
  const provider = resolveDatabaseProvider();
  logger.info('Initializing persistent database layer', {
    provider,
    env: getSafeEnvSummary(),
  });

  if (cfg.isProduction && provider !== 'postgresql') {
    throw new Error(
      '[PRODUCTION DATABASE ERROR] Production deployment on Vercel requires a durable managed PostgreSQL database (e.g. Neon). DATABASE_URL is missing or invalid.'
    );
  }

  const adapter = getDatabaseAdapter();
  await adapter.init();

  if (provider === 'postgresql') {
    const pgHasData = await adapter.hasExistingData();
    if (pgHasData) {
      // Skip full-database in-memory hydration on Vercel serverless cold starts to minimize
      // cold-start latency and connection hold time — authoritative routes query PostgreSQL directly.
      if (!cfg.isVercel) {
        await adapter.hydrateMemoryDb(db);
      }
    } else {
      const shouldSeedDemo = cfg.demoMode || (!cfg.isProduction && !cfg.isVercel);
      if (shouldSeedDemo) {
        await adapter.syncFromMemoryDb(db);
      } else {
        db.clearAll();
      }
    }

    // Never initialize or fall back to SQLite in production or Vercel environments
    if (!cfg.isProduction && !cfg.isVercel) {
      try {
        await persistentSqlite.init();
      } catch {
        // optional local non-production mirror
      }
    }

    await blockchainAdapter.loadFromDatabase();
  } else {
    if (cfg.isProduction || cfg.isVercel) {
      throw new Error(
        '[PRODUCTION DATABASE ERROR] Refusing to start with SQLite in production environment.'
      );
    }
    await persistentSqlite.init();
    if (persistentSqlite.hasExistingData()) {
      persistentSqlite.hydrateMemoryDb(db);
    } else {
      persistentSqlite.syncFromMemoryDb(db);
    }
    await blockchainAdapter.loadFromDatabase();
  }
}

export async function startServer(): Promise<void> {
  await initDb();
  const cfg = getEnvConfig();
  const serveBuiltClient = cfg.isProduction || process.env.SERVE_STATIC_CLIENT === 'true';

  if (!serveBuiltClient && !cfg.isVercel) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (!cfg.isVercel) {
    // Serve ONLY client static build output (dist/client) — never dist/server.
    // Content-hashed /assets/* files receive immutable 1-year browser caching; HTML/SW/manifest stay revalidated.
    const clientDistPath = path.join(process.cwd(), 'dist', 'client');
    app.use(
      '/assets',
      express.static(path.join(clientDistPath, 'assets'), {
        dotfiles: 'ignore',
        maxAge: '1y',
        immutable: true,
      })
    );
    app.use(
      express.static(clientDistPath, {
        dotfiles: 'ignore',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(clientDistPath, 'index.html'));
    });
  }

  if (!cfg.isVercel) {
    const server = app.listen(PORT, '0.0.0.0', () => {
      logger.info('CipherLedger API server listening', {
        port: PORT,
        nodeEnv: cfg.nodeEnv,
        clientDistPath: serveBuiltClient ? 'dist/client' : 'vite-middleware',
      });
    });
    server.on('error', (err: Error) => {
      logger.error('HTTP server failed to bind port', { port: PORT, err });
    });
  }
}

if (!process.env.VERCEL && process.env.NODE_ENV !== 'test' && !process.env.IS_INTEGRATION_TEST) {
  startServer();
}

export default app;
