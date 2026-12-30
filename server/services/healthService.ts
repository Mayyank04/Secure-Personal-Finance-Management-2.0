import { getEnvConfig } from '../config/env.js';
import { getDatabaseAdapter } from '../database.js';
import { LATEST_MIGRATION_VERSION } from '../db/migrations/index.js';
import { getServerAuthorityKeys } from '../security.js';
import { getEmailDeliveryStatus } from './emailService.js';

export const APP_HEALTH_VERSION = '3.0.0-phase24';

export interface LivenessPayload {
  status: 'ok';
  service: string;
  uptime: number;
  timestamp: string;
  version: string;
}

export interface HealthResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

export class HealthService {
  public getLiveness(): LivenessPayload {
    return {
      status: 'ok',
      service: 'cipherledger-api',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      version: APP_HEALTH_VERSION,
    };
  }

  public async checkReadiness(): Promise<HealthResult> {
    const cfg = getEnvConfig();
    const adapter = getDatabaseAdapter();
    const provider = adapter.provider;
    const emailDelivery = getEmailDeliveryStatus();
    const signingKeySource = getServerAuthorityKeys().source;

    if (cfg.isProduction && (!cfg.databaseUrl || provider !== 'postgresql')) {
      return {
        httpStatus: 503,
        body: {
          status: 'error',
          ready: false,
          environment: 'production',
          database: 'disconnected',
          provider: 'none',
          emailDelivery,
          signingKeySource,
          error:
            'Missing DATABASE_URL configuration in production environment. A managed PostgreSQL database is required for durable persistence.',
          timestamp: new Date().toISOString(),
          version: APP_HEALTH_VERSION,
        },
      };
    }

    const startedAt = Date.now();
    try {
      const health = await adapter.healthCheck();
      const databaseLatencyMs = Date.now() - startedAt;
      if (!health.connected || health.status !== 'ok') {
        return {
          httpStatus: 503,
          body: {
            status: 'error',
            ready: false,
            environment: cfg.isProduction ? 'production' : cfg.nodeEnv,
            database: 'disconnected',
            databaseLatencyMs,
            provider,
            emailDelivery,
            signingKeySource,
            error: 'Persistent database connectivity check failed.',
            timestamp: new Date().toISOString(),
            version: APP_HEALTH_VERSION,
          },
        };
      }

      return {
        httpStatus: 200,
        body: {
          status: 'ok',
          ready: true,
          environment: cfg.isProduction ? 'production' : cfg.nodeEnv,
          database: 'connected',
          databaseLatencyMs,
          provider,
          migrationVersion: health.migrationVersion || LATEST_MIGRATION_VERSION,
          emailDelivery,
          signingKeySource,
          timestamp: new Date().toISOString(),
          version: APP_HEALTH_VERSION,
        },
      };
    } catch {
      const databaseLatencyMs = Date.now() - startedAt;
      return {
        httpStatus: 503,
        body: {
          status: 'error',
          ready: false,
          environment: cfg.isProduction ? 'production' : cfg.nodeEnv,
          database: 'disconnected',
          databaseLatencyMs,
          provider,
          emailDelivery,
          signingKeySource,
          error: 'Persistent database health verification failed.',
          timestamp: new Date().toISOString(),
          version: APP_HEALTH_VERSION,
        },
      };
    }
  }

  public async checkHealth(): Promise<HealthResult> {
    const res = await this.checkReadiness();
    const { ready: _ready, ...rest } = res.body;
    return {
      httpStatus: res.httpStatus,
      body: rest,
    };
  }
}

export const healthService = new HealthService();
