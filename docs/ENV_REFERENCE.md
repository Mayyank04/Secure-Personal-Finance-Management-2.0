# CipherLedger AI 3.0 — Environment Variable Reference

All runtime environment variables are parsed and validated through Zod in `server/config/env.ts`. Production deployments fail closed on missing critical secrets or missing PostgreSQL configuration.

| Variable | Required in Prod | Default | Description & Security Guidance |
|---|---|---|---|
| `NODE_ENV` | Yes | `development` | `development` \| `test` \| `production`. Automatically treated as production when `VERCEL` is set. |
| `PORT` | No | `3002` | Local HTTP bind port (ignored on Vercel serverless). |
| `LOG_LEVEL` | No | `info` (prod), `debug` (dev), `warn` (test) | Structured JSON logger level: `debug` \| `info` \| `warn` \| `error` \| `silent`. |
| `DATABASE_URL` | **Yes** | *(unset)* | PostgreSQL connection string (`postgresql://...`). Production refuses to fall back to SQLite and returns HTTP `503` on `/api/ready` if unset or unreachable. |
| `DATABASE_CA_CERT` | No | *(unset)* | Optional PEM CA certificate string (escaped `\n`) for PostgreSQL TLS verification (`rejectUnauthorized: true`). |
| `PGSSLROOTCERT` | No | *(unset)* | Optional filesystem path to CA certificate bundle for PostgreSQL TLS. |
| `DATABASE_SSL_ALLOW_SELF_SIGNED` | No | `false` | Set `true` **only** if explicitly opting into self-signed DB TLS certificates. Never enable casually in production. |
| `SESSION_SECRET` | **Yes** | *(unset)* | Minimum 32-character cryptographically random secret (`openssl rand -hex 32`). `AUTH_SECRET` is accepted as a legacy alias. |
| `MFA_ENCRYPTION_KEY` | Recommended | HKDF subkey of `SESSION_SECRET` | Dedicated 32+ char key for AES-256-GCM encryption of TOTP secrets (`enc:v1:...`). |
| `DATA_ENCRYPTION_KEY` | Recommended | HKDF subkey of `SESSION_SECRET` | Dedicated 32+ char key for AES-256-GCM encryption of KYC PII fields (`enc:pii:v1:...`) and private vault files (`CLPF1`). |
| `BACKUP_ENCRYPTION_KEY` | Recommended | HKDF subkey of `DATA_ENCRYPTION_KEY` / `SESSION_SECRET` | Dedicated 32+ char root key for per-tenant HKDF default backup encryption. |
| `SIGNING_PRIVATE_KEY_PEM` | Recommended | Ephemeral per-process Ed25519 key | Persistent PKCS#8 Ed25519 private key PEM (newlines escaped as `\n`) for cross-cold-start backup and ledger checkpoint verification. |
| `ALLOWED_ORIGINS` | **Yes** | *(empty)* | Comma-separated exact origins (`https://your-domain.com`). Wildcard `*` and `*.vercel.app` are rejected for credentialed production CORS. |
| `APP_PUBLIC_URL` | Recommended | `http://localhost:<PORT>` | Canonical public base URL used to construct email verification and password reset links. |
| `TRUST_PROXY_HOPS` | No | `1` on Vercel, `0` locally | Integer `0`–`5` passed to Express `trust proxy`. Prevents `X-Forwarded-For` spoofing of rate limits. |
| `EMAIL_PROVIDER` | Recommended | Auto-detected | `resend` \| `webhook` \| `capture` (dev/test only) \| `disabled`. In production without `resend` or `webhook`, outbound mail reports blocked rather than leaking tokens in HTTP responses. |
| `RESEND_API_KEY` | When `EMAIL_PROVIDER=resend` | *(unset)* | Resend transactional email API key. |
| `EMAIL_FROM` | Recommended | `CipherLedger AI <no-reply@cipherledger.local>` | Verified sender identity for verification and recovery emails. |
| `EMAIL_WEBHOOK_URL` | When `EMAIL_PROVIDER=webhook` | *(unset)* | Public HTTPS outbound webhook URL (validated against SSRF targets by `server/core/ssrf.ts`). |
| `EMAIL_WEBHOOK_SECRET` | Recommended for webhook | *(unset)* | Shared HMAC signing secret for outbound email webhook payloads. |
| `GEMINI_API_KEY` | No | *(unset)* | Optional Google Gemini API key. External calls are gated by explicit user privacy consent and server-side PII redaction; falls back to deterministic local engine when unset. |
| `DEMO_MODE` | No | `false` | Enables isolated demo account & dev sandbox routes. **Keep `false` in production.** |
| `ENABLE_API_DOCS` | No | `false` | When `false` in `NODE_ENV=production`, `/api/docs` and `/api/docs/openapi.json` return HTTP `404`. |
| `PRIVATE_STORAGE_DIR` | No | `./data/private-vault` | Non-web-accessible directory for encrypted binary receipts/KYC demo attachments. Never place inside `dist/client`. |
| `SQLITE_STORAGE_DIR` | No (Dev/Test only) | `./data` | Local SQLite directory when `DATABASE_URL` is unset in non-production. |
| `DEFAULT_RETENTION_DAYS` | No | `365` | Default notification/telemetry retention window (`30`–`3650` days). |
| `DEFAULT_SESSION_TIMEOUT_MINUTES` | No | `30` | Inactivity timeout window (`5`–`1440` minutes). |

Reference templates:
- Local development: `.env.example`
- Staging / Preview: `.env.staging.example`
- Production: `.env.production.example`
