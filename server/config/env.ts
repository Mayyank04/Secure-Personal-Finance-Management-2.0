import { z } from 'zod';

const INSECURE_DEV_FALLBACK_SECRET = 'aegis_fintech_session_hmac_secret_2026';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3002),
  DATABASE_URL: z.string().trim().optional(),
  SESSION_SECRET: z.string().trim().optional(),
  AUTH_SECRET: z.string().trim().optional(),
  DEMO_MODE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  GEMINI_API_KEY: z.string().trim().optional(),
  ALLOWED_ORIGINS: z.string().trim().optional(),
  DEFAULT_SESSION_TIMEOUT_MINUTES: z.coerce.number().int().min(5).max(1440).default(30),
  SQLITE_STORAGE_DIR: z.string().trim().optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).optional(),
  VERCEL: z.string().optional(),
  IS_INTEGRATION_TEST: z.string().optional(),
});

export interface AppEnvConfig {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  isTest: boolean;
  isDevelopment: boolean;
  isVercel: boolean;
  isIntegrationTest: boolean;
  port: number;
  databaseUrl?: string;
  sessionSecret?: string;
  demoMode: boolean;
  geminiApiKey?: string;
  allowedOrigins: string[];
  defaultSessionTimeoutMinutes: number;
  sqliteStorageDir?: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
}

let cachedConfig: AppEnvConfig | null = null;
let cachedEnvFingerprint: string | null = null;

function computeEnvFingerprint(raw: NodeJS.ProcessEnv): string {
  return [
    raw.NODE_ENV ?? '',
    raw.PORT ?? '',
    raw.DATABASE_URL ?? '',
    raw.SESSION_SECRET ?? '',
    raw.AUTH_SECRET ?? '',
    raw.DEMO_MODE ?? '',
    raw.ALLOWED_ORIGINS ?? '',
    raw.LOG_LEVEL ?? '',
    raw.VERCEL ?? '',
    raw.IS_INTEGRATION_TEST ?? '',
  ].join('|');
}

export function parseEnv(raw: NodeJS.ProcessEnv = process.env): AppEnvConfig {
  const parsed = envSchema.safeParse({
    NODE_ENV: raw.NODE_ENV || 'development',
    PORT: raw.PORT || '3002',
    DATABASE_URL: raw.DATABASE_URL,
    SESSION_SECRET: raw.SESSION_SECRET,
    AUTH_SECRET: raw.AUTH_SECRET,
    DEMO_MODE: raw.DEMO_MODE === 'true' || raw.DEMO_MODE === 'false' ? raw.DEMO_MODE : undefined,
    GEMINI_API_KEY: raw.GEMINI_API_KEY,
    ALLOWED_ORIGINS: raw.ALLOWED_ORIGINS,
    DEFAULT_SESSION_TIMEOUT_MINUTES: raw.DEFAULT_SESSION_TIMEOUT_MINUTES || '30',
    SQLITE_STORAGE_DIR: raw.SQLITE_STORAGE_DIR,
    LOG_LEVEL: raw.LOG_LEVEL,
    VERCEL: raw.VERCEL,
    IS_INTEGRATION_TEST: raw.IS_INTEGRATION_TEST,
  });

  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`[Environment Configuration Error] Invalid environment variables: ${issues}`);
  }

  const data = parsed.data;
  const isVercel = Boolean(data.VERCEL);
  const isProduction = data.NODE_ENV === 'production' || isVercel;
  const isTest = data.NODE_ENV === 'test' || Boolean(data.IS_INTEGRATION_TEST);
  const isDevelopment = !isProduction && !isTest;

  const resolvedSecret = data.SESSION_SECRET || data.AUTH_SECRET;
  const allowedOrigins = (data.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  const geminiKey =
    data.GEMINI_API_KEY &&
    data.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY' &&
    data.GEMINI_API_KEY !== 'your_gemini_api_key_here'
      ? data.GEMINI_API_KEY
      : undefined;

  const defaultLogLevel = isTest ? 'warn' : isProduction ? 'info' : 'debug';

  return {
    nodeEnv: data.NODE_ENV,
    isProduction,
    isTest,
    isDevelopment,
    isVercel,
    isIntegrationTest: Boolean(data.IS_INTEGRATION_TEST),
    port: data.PORT,
    databaseUrl: data.DATABASE_URL || undefined,
    sessionSecret: resolvedSecret || undefined,
    demoMode: Boolean(data.DEMO_MODE),
    geminiApiKey: geminiKey,
    allowedOrigins,
    defaultSessionTimeoutMinutes: data.DEFAULT_SESSION_TIMEOUT_MINUTES,
    sqliteStorageDir: data.SQLITE_STORAGE_DIR || undefined,
    logLevel: data.LOG_LEVEL || defaultLogLevel,
  };
}

export function getEnvConfig(raw: NodeJS.ProcessEnv = process.env): AppEnvConfig {
  const fp = computeEnvFingerprint(raw);
  if (cachedConfig && cachedEnvFingerprint === fp) {
    return cachedConfig;
  }
  cachedConfig = parseEnv(raw);
  cachedEnvFingerprint = fp;
  return cachedConfig;
}

export function resetEnvConfigCache(): void {
  cachedConfig = null;
  cachedEnvFingerprint = null;
}

export function validateProductionEnv(raw: NodeJS.ProcessEnv = process.env): AppEnvConfig {
  const cfg = parseEnv(raw);
  if (cfg.isProduction) {
    if (
      !cfg.databaseUrl ||
      (!cfg.databaseUrl.startsWith('postgres://') && !cfg.databaseUrl.startsWith('postgresql://'))
    ) {
      throw new Error(
        '[PRODUCTION DATABASE ERROR] Production deployment requires a valid PostgreSQL DATABASE_URL.'
      );
    }
    if (
      !cfg.sessionSecret ||
      cfg.sessionSecret === INSECURE_DEV_FALLBACK_SECRET ||
      cfg.sessionSecret.length < 32
    ) {
      throw new Error(
        '[PRODUCTION SECURITY ERROR] Production deployment requires SESSION_SECRET of at least 32 characters.'
      );
    }
  }
  return cfg;
}

export function getSafeEnvSummary(raw: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  const cfg = getEnvConfig(raw);
  let databaseTarget = 'sqlite-local';
  if (cfg.databaseUrl) {
    try {
      const u = new URL(cfg.databaseUrl);
      databaseTarget = `${u.protocol}//${u.hostname}:${u.port || '5432'}${u.pathname}`;
    } catch {
      databaseTarget = 'invalid-url';
    }
  }
  return {
    nodeEnv: cfg.nodeEnv,
    isProduction: cfg.isProduction,
    isTest: cfg.isTest,
    isVercel: cfg.isVercel,
    port: cfg.port,
    databaseTarget,
    sessionSecretConfigured: Boolean(cfg.sessionSecret && cfg.sessionSecret.length >= 32),
    demoMode: cfg.demoMode,
    geminiConfigured: Boolean(cfg.geminiApiKey),
    allowedOriginsCount: cfg.allowedOrigins.length,
    logLevel: cfg.logLevel,
  };
}
