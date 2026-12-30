import { getEnvConfig } from '../config/env.js';
import { redactPiiFromText } from '../services/piiRedaction.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const SENSITIVE_KEY_PATTERN =
  /(pass(word|phrase)?|secret|token|ticket|authorization|cookie|api[-_]?key|salt|hash|mfa[-_]?secret|recovery[-_]?codes?|document[-_]?number|database[-_]?url|private[-_]?key|connection[-_]?string|date[-_]?of[-_]?birth|dob|address|aadhaar|pan[-_]?number|ssn|card[-_]?number|account[-_]?number|ocr[-_]?text|raw[-_]?text|image[-_]?base64|image[-_]?data|document[-_]?image[-_]?uri)/i;

const CREDENTIAL_URL_PATTERN = /(postgres(?:ql)?:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi;
const BEARER_PATTERN = /(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi;
const QUERY_TOKEN_PATTERN =
  /([?&](?:token|ticket|resetToken|verificationToken|api_key|key)=)([^&\s]+)/gi;

export function redactString(input: string): string {
  const credentialScrubbed = input
    .replace(CREDENTIAL_URL_PATTERN, '$1***REDACTED***$3')
    .replace(BEARER_PATTERN, '$1***REDACTED***')
    .replace(QUERY_TOKEN_PATTERN, '$1***REDACTED***');
  return redactPiiFromText(credentialScrubbed);
}

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[MaxDepth]';
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return redactString(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
      ...(getEnvConfig().isDevelopment && value.stack ? { stack: redactString(value.stack) } : {}),
    };
  }

  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactValue(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (
        SENSITIVE_KEY_PATTERN.test(key) &&
        !(typeof val === 'boolean' && key.endsWith('Configured'))
      ) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactValue(val, depth + 1);
      }
    }
    return out;
  }

  return String(value);
}

export interface LogContext {
  correlationId?: string;
  userId?: string;
  module?: string;
  [key: string]: unknown;
}

export class StructuredLogger {
  private readonly baseContext: LogContext;

  constructor(baseContext: LogContext = {}) {
    this.baseContext = baseContext;
  }

  public child(context: LogContext): StructuredLogger {
    return new StructuredLogger({ ...this.baseContext, ...context });
  }

  private shouldLog(level: Exclude<LogLevel, 'silent'>): boolean {
    const configuredLevel = getEnvConfig().logLevel;
    return LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[configuredLevel];
  }

  private emit(
    level: Exclude<LogLevel, 'silent'>,
    message: string,
    meta?: Record<string, unknown>
  ): void {
    if (!this.shouldLog(level)) return;

    const entry = {
      timestamp: new Date().toISOString(),
      level,
      service: 'cipherledger-api',
      message: redactString(message),
      ...(redactValue({ ...this.baseContext, ...(meta || {}) }) as Record<string, unknown>),
    };

    const serialized = JSON.stringify(entry);
    if (level === 'error') {
      console.error(serialized);
    } else if (level === 'warn') {
      console.warn(serialized);
    } else {
      console.log(serialized);
    }
  }

  public debug(message: string, meta?: Record<string, unknown>): void {
    this.emit('debug', message, meta);
  }

  public info(message: string, meta?: Record<string, unknown>): void {
    this.emit('info', message, meta);
  }

  public warn(message: string, meta?: Record<string, unknown>): void {
    this.emit('warn', message, meta);
  }

  public error(message: string, meta?: Record<string, unknown>): void {
    this.emit('error', message, meta);
  }
}

export const logger = new StructuredLogger();

export function createRequestLogger(correlationId: string, module?: string): StructuredLogger {
  return logger.child({ correlationId, ...(module ? { module } : {}) });
}
