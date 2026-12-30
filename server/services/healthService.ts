import { getEnvConfig } from '../config/env.js';
import { getDatabaseAdapter } from '../database.js';
import { LATEST_MIGRATION_VERSION } from '../db/migrations/index.js';
import { getEmailDeliveryStatus } from './emailService.js';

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
      version: '3.0.0-phase03',
    };
  }

  public async checkReadiness(): Promise<HealthResult> {
    const cfg = getEnvConfig();
    const adapter = getDatabaseAdapter();
    const provider = adapter.provider;
    const emailDelivery = getEmailDeliveryStatus();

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
          error:
            'Missing DATABASE_URL configuration in production environment. A managed PostgreSQL database is required for durable persistence.',
          timestamp: new Date().toISOString(),
          version: '3.0.0-phase03',
        },
      };
    }

    try {
      const health = await adapter.healthCheck();
      if (!health.connected || health.status !== 'ok') {
        return {
          httpStatus: 503,
          body: {
            status: 'error',
            ready: false,
            environment: cfg.isProduction ? 'production' : cfg.nodeEnv,
            database: 'disconnected',
            provider,
            emailDelivery,
            error: 'Persistent database connectivity check failed.',
            timestamp: new Date().toISOString(),
            version: '3.0.0-phase03',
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
          provider,
          migrationVersion: health.migrationVersion || LATEST_MIGRATION_VERSION,
          emailDelivery,
          timestamp: new Date().toISOString(),
          version: '3.0.0-phase03',
        },
      };
    } catch {
      return {
        httpStatus: 503,
        body: {
          status: 'error',
          ready: false,
          environment: cfg.isProduction ? 'production' : cfg.nodeEnv,
          database: 'disconnected',
          provider,
          emailDelivery,
          error: 'Persistent database health verification failed.',
          timestamp: new Date().toISOString(),
          version: '3.0.0-phase03',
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
