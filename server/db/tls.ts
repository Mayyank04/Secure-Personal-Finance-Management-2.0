import fs from 'fs';
import type { ConnectionOptions } from 'tls';

/**
 * Resolves PostgreSQL TLS configuration with strict certificate verification by default
 * for non-localhost production deployments (OWASP ASVS V9.2 / SEC-H07).
 *
 * - Localhost connections (`localhost`, `127.0.0.1`, `::1`) without `sslmode=require` return `undefined`.
 * - Non-localhost connections verify server certificates (`rejectUnauthorized: true`) by default.
 * - Custom CA certificates may be supplied via `DATABASE_CA_CERT` (PEM string) or `PGSSLROOTCERT` (file path).
 * - Self-signed certificates are permitted ONLY if explicitly opted in via `DATABASE_SSL_ALLOW_SELF_SIGNED=true`.
 */
export function buildPostgresSslConfig(connectionString: string): ConnectionOptions | undefined {
  const isLocalhost =
    connectionString.includes('localhost') ||
    connectionString.includes('127.0.0.1') ||
    connectionString.includes('::1');

  const useSsl = connectionString.includes('sslmode=require') || !isLocalhost;
  if (!useSsl) return undefined;

  const allowSelfSigned = process.env.DATABASE_SSL_ALLOW_SELF_SIGNED === 'true';
  const sslConfig: ConnectionOptions = {
    rejectUnauthorized: !allowSelfSigned,
  };

  if (process.env.DATABASE_CA_CERT && process.env.DATABASE_CA_CERT.trim()) {
    sslConfig.ca = process.env.DATABASE_CA_CERT.replace(/\\n/g, '\n');
  } else if (process.env.PGSSLROOTCERT && fs.existsSync(process.env.PGSSLROOTCERT)) {
    sslConfig.ca = fs.readFileSync(process.env.PGSSLROOTCERT, 'utf8');
  }

  return sslConfig;
}
