import { z } from 'zod';

const INSECURE_DEV_FALLBACK_SECRET = 'aegis_fintech_session_hmac_secret_2026';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3002),
  DATABASE_URL: z.string().trim().optional(),
  SESSION_SECRET: z.string().trim().optional(),
  AUTH_SECRET: z.string().trim().optional(),
  MFA_ENCRYPTION_KEY: z.string().trim().optional(),
  DATA_ENCRYPTION_KEY: z.string().trim().optional(),
  BACKUP_ENCRYPTION_KEY: z.string().trim().optional(),
  SIGNING_PRIVATE_KEY_PEM: z.string().trim().optional(),
  DATABASE_CA_CERT: z.string().trim().optional(),
  ENABLE_API_DOCS: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  PRIVATE_STORAGE_DIR: z.string().trim().optional(),
  DEFAULT_RETENTION_DAYS: z.coerce.number().int().min(30).max(3650).default(365),
  EMAIL_PROVIDER: z.enum(['resend', 'webhook', 'capture', 'disabled']).optional(),
  RESEND_API_KEY: z.string().trim().optional(),
  EMAIL_FROM: z.string().trim().optional(),
  EMAIL_WEBHOOK_URL: z.string().trim().optional(),
  EMAIL_WEBHOOK_SECRET: z.string().trim().optional(),
  APP_PUBLIC_URL: z.string().trim().optional(),
  DEMO_MODE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  GEMINI_API_KEY: z.string().trim().optional(),
  ALLOWED_ORIGINS: z.string().trim().optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).optional(),
  DEFAULT_SESSION_TIMEOUT_MINUTES: z.coerce.number().int().min(5).max(1440).default(30),
  SQLITE_STORAGE_DIR: z.string().trim().optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).optional(),
  VERCEL: z.string().optional(),
  IS_INTEGRATION_TEST: z.string().optional(),
});

export type EmailProviderMode = 'resend' | 'webhook' | 'capture' | 'disabled';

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
  mfaEncryptionKey?: string;
  dataEncryptionKey?: string;
  backupEncryptionKey?: string;
  signingPrivateKeyConfigured: boolean;
  enableApiDocs: boolean;
  privateStorageDir?: string;
  defaultRetentionDays: number;
  emailProvider: EmailProviderMode;
  resendApiKey?: string;
  emailFrom: string;
  emailWebhookUrl?: string;
  emailWebhookSecret?: string;
  appPublicUrl: string;
  demoMode: boolean;
  geminiApiKey?: string;
  allowedOrigins: string[];
  trustProxyHops: number;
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
    raw.MFA_ENCRYPTION_KEY ?? '',
    raw.DATA_ENCRYPTION_KEY ?? '',
    raw.BACKUP_ENCRYPTION_KEY ?? '',
    raw.SIGNING_PRIVATE_KEY_PEM ? '1' : '0',
    raw.ENABLE_API_DOCS ?? '',
    raw.PRIVATE_STORAGE_DIR ?? '',
    raw.DEFAULT_RETENTION_DAYS ?? '',
    raw.EMAIL_PROVIDER ?? '',
    raw.RESEND_API_KEY ?? '',
    raw.EMAIL_FROM ?? '',
    raw.EMAIL_WEBHOOK_URL ?? '',
    raw.EMAIL_WEBHOOK_SECRET ?? '',
    raw.APP_PUBLIC_URL ?? '',
    raw.DEMO_MODE ?? '',
    raw.ALLOWED_ORIGINS ?? '',
    raw.TRUST_PROXY_HOPS ?? '',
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
    MFA_ENCRYPTION_KEY: raw.MFA_ENCRYPTION_KEY,
    DATA_ENCRYPTION_KEY: raw.DATA_ENCRYPTION_KEY,
    BACKUP_ENCRYPTION_KEY: raw.BACKUP_ENCRYPTION_KEY,
    SIGNING_PRIVATE_KEY_PEM: raw.SIGNING_PRIVATE_KEY_PEM,
    DATABASE_CA_CERT: raw.DATABASE_CA_CERT,
    ENABLE_API_DOCS:
      raw.ENABLE_API_DOCS === 'true' || raw.ENABLE_API_DOCS === 'false'
        ? raw.ENABLE_API_DOCS
        : undefined,
    PRIVATE_STORAGE_DIR: raw.PRIVATE_STORAGE_DIR,
    DEFAULT_RETENTION_DAYS: raw.DEFAULT_RETENTION_DAYS || '365',
    EMAIL_PROVIDER:
      raw.EMAIL_PROVIDER === 'resend' ||
      raw.EMAIL_PROVIDER === 'webhook' ||
      raw.EMAIL_PROVIDER === 'capture' ||
      raw.EMAIL_PROVIDER === 'disabled'
        ? raw.EMAIL_PROVIDER
        : undefined,
    RESEND_API_KEY: raw.RESEND_API_KEY,
    EMAIL_FROM: raw.EMAIL_FROM,
    EMAIL_WEBHOOK_URL: raw.EMAIL_WEBHOOK_URL,
    EMAIL_WEBHOOK_SECRET: raw.EMAIL_WEBHOOK_SECRET,
    APP_PUBLIC_URL: raw.APP_PUBLIC_URL,
    DEMO_MODE: raw.DEMO_MODE === 'true' || raw.DEMO_MODE === 'false' ? raw.DEMO_MODE : undefined,
    GEMINI_API_KEY: raw.GEMINI_API_KEY,
    ALLOWED_ORIGINS: raw.ALLOWED_ORIGINS,
    TRUST_PROXY_HOPS:
      raw.TRUST_PROXY_HOPS !== undefined && raw.TRUST_PROXY_HOPS !== ''
        ? raw.TRUST_PROXY_HOPS
        : undefined,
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

  const resendApiKey =
    data.RESEND_API_KEY && data.RESEND_API_KEY !== 're_your_api_key_here'
      ? data.RESEND_API_KEY
      : undefined;

  const emailWebhookUrl = data.EMAIL_WEBHOOK_URL || undefined;

  let emailProvider: EmailProviderMode;
  if (data.EMAIL_PROVIDER) {
    // Never allow development-only mail capture in production
    emailProvider =
      isProduction && data.EMAIL_PROVIDER === 'capture' ? 'disabled' : data.EMAIL_PROVIDER;
  } else if (resendApiKey) {
    emailProvider = 'resend';
  } else if (emailWebhookUrl) {
    emailProvider = 'webhook';
  } else if (isProduction) {
    emailProvider = 'disabled';
  } else {
    emailProvider = 'capture';
  }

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
    mfaEncryptionKey: data.MFA_ENCRYPTION_KEY || undefined,
    dataEncryptionKey: data.DATA_ENCRYPTION_KEY || undefined,
    backupEncryptionKey: data.BACKUP_ENCRYPTION_KEY || undefined,
    signingPrivateKeyConfigured: Boolean(data.SIGNING_PRIVATE_KEY_PEM),
    enableApiDocs: Boolean(data.ENABLE_API_DOCS),
    privateStorageDir: data.PRIVATE_STORAGE_DIR || undefined,
    defaultRetentionDays: data.DEFAULT_RETENTION_DAYS,
    emailProvider,
    resendApiKey,
    emailFrom: data.EMAIL_FROM || 'CipherLedger AI <no-reply@cipherledger.local>',
    emailWebhookUrl,
    emailWebhookSecret: data.EMAIL_WEBHOOK_SECRET || undefined,
    appPublicUrl: (data.APP_PUBLIC_URL || `http://localhost:${data.PORT}`).replace(/\/+$/, ''),
    demoMode: Boolean(data.DEMO_MODE),
    geminiApiKey: geminiKey,
    allowedOrigins,
    trustProxyHops: data.TRUST_PROXY_HOPS !== undefined ? data.TRUST_PROXY_HOPS : isVercel ? 1 : 0,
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
    mfaEncryptionKeyDedicated: Boolean(cfg.mfaEncryptionKey && cfg.mfaEncryptionKey.length >= 32),
    dataEncryptionKeyDedicated: Boolean(
      cfg.dataEncryptionKey && cfg.dataEncryptionKey.length >= 32
    ),
    defaultRetentionDays: cfg.defaultRetentionDays,
    emailProvider: cfg.emailProvider,
    emailConfigured: cfg.emailProvider === 'resend' || cfg.emailProvider === 'webhook',
    demoMode: cfg.demoMode,
    geminiConfigured: Boolean(cfg.geminiApiKey),
    allowedOriginsCount: cfg.allowedOrigins.length,
    trustProxyHops: cfg.trustProxyHops,
    logLevel: cfg.logLevel,
  };
}
