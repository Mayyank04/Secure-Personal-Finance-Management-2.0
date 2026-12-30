# CipherLedger AI 3.0 — Known Limitations, Boundaries & Disclaimers

This document transparently records system boundaries, unavailable external integrations, laboratory vs. field testing distinctions, and non-engineering items requiring owner review prior to public production onboarding.

---

## 1. Regulatory, Legal & Compliance Scope

- **Not a Regulated Financial Institution:** CipherLedger AI is an academic/demonstration personal finance management application. It is not a licensed bank, payment processor, broker-dealer, tax advisor, or regulated financial advisor.
- **Simulated KYC Workflow:** The KYC module (`server/routes/kycRoutes.ts`) is an explicit simulated demonstration workflow only. It blocks real regulated Indian Aadhaar/PAN submissions, encrypts demo fields at rest, and does not perform regulated identity verification.
- **Legal Placeholders Pending Owner Review:** The in-app Terms of Service (`TermsOfServiceView.tsx`) and Privacy Policy (`PrivacyPolicyView.tsx`) accurately reflect implemented technical behavior, but legal entity name, jurisdiction, registered agent address, and designated Data Protection Officer (DPO) contact email remain placeholders requiring owner/legal sign-off before public commercial operation.

---

## 2. Cryptographic Audit Chain Semantics

- **Local Append-Only Hash Chain (Not a Decentralized Blockchain):** CipherLedger's audit ledger is a PostgreSQL-backed, advisory-locked SHA-256 hash chain with Ed25519 checkpoints. It provides tamper evidence against unauthorized off-chain modification of financial records when checkpoints are verified independently, but it is **not** a decentralized consensus blockchain network (e.g., Ethereum or Hyperledger multi-org fabric).
- **Persistent Signing Key Required in Production:** Without `SIGNING_PRIVATE_KEY_PEM` configured in the hosting environment, Ed25519 signing falls back to an ephemeral per-process key (flagged by `signingKeySource: "ephemeral"` on `/api/ready`). Operators must configure `SIGNING_PRIVATE_KEY_PEM` before production launch.

---

## 3. External Services & Unavailable Local Integrations

The following third-party integrations were verified through local deterministic contracts and mocks/captures rather than live external production accounts during autonomous local testing:

| External Integration | Current Implementation | Verification Limitation |
|---|---|---|
| **Transactional Email (Resend / Webhook)** | Implemented in `server/services/emailService.ts` with SSRF protection & fail-closed production status | Verified locally via dev mail capture sink (`EMAIL_PROVIDER=capture`); live Resend API delivery requires operator API key & verified domain |
| **Google Gemini External AI** | Implemented with server-side PII redaction & consent gating (`server/services/aiAssistantService.ts`) | Verified locally via deterministic grounded engine & redaction unit/integration tests; live Gemini responses require operator `GEMINI_API_KEY` |
| **Live Exchange Rates** | Implemented in `server/currencyService.ts` with caching & honest stale/unavailable error reporting | Live upstream FX API latency/availability depends on external provider uptime |
| **Remote Hosting & Staging Deployment** | `vercel.json`, `.env.staging.example`, `.env.production.example`, and `.github/workflows/ci.yml` configured | No remote `git push`, GitHub Actions run, or Vercel staging/production deployment has been executed without explicit owner authorization |
| **External SAST/DAST CLI Scanners** | Covered via `npm audit` (0 vulnerabilities), custom static SAST assertions, and live PostgreSQL penetration test suite (`test:pentest`) | Third-party CLIs (`semgrep`, `gitleaks`, `trivy`, `OWASP ZAP`) are not installed on the local development workstation |
| **Web Push / Native Mobile Devices** | Responsive PWA verified in desktop Chromium, Firefox 162, and WebKit 27.2 across `360px`–`1920px` viewports | Physical iOS Safari / Android Chrome install prompts and external push-notification relays were not tested on physical hardware |

---

## 4. Laboratory vs. Production Performance Metrics

- Phase 22 Web Vitals (`LCP 256 ms` Landing / `296 ms` Dashboard), PostgreSQL `EXPLAIN ANALYZE` query plans (`0.043 ms` indexed ledger scan), and load benchmarks (`99.8 req/s`, `p95 194.8 ms` across 15 concurrent sessions with 2,000 transactions) were measured locally on Apple M4 hardware against local PostgreSQL 14.20.
- Real-world production latency will vary based on serverless cold starts, geographic distance between Vercel edge/functions and the managed PostgreSQL region, and user device/network speed.

---

## 5. AI & Forecasting Disclaimers

- Financial forecasts and anomaly alerts are statistical estimates derived strictly from the user's recorded transaction history. They explicitly disclose limited-data states when history is insufficient and must not be relied upon as guaranteed future cash flows or professional financial advice.
- Receipt OCR (`tesseract.js`) and deterministic voice parsing always present extracted fields for user review and correction prior to ledger posting; noisy or unreadable inputs never invent synthetic amounts or merchants.
