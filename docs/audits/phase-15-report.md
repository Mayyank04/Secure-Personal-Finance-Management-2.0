# Phase 15 Audit Report — Receipt OCR, Private Storage & Voice Expense Entry

## 1. Phase Number and Objective
- **Phase:** Phase 15 (`upgrade/15-ocr-voice`)
- **Objective:** Harden receipt scanning, encrypted private receipt storage, and voice expense entry so OCR and speech pipelines extract merchant, date, amount, tax, and currency with honest confidence indicators, never fabricate missing amounts or substitute fake sample receipts on error, enforce strict upload validation and deletion, repair microphone/speech lifecycles with full manual text/form fallbacks, and require explicit user confirmation before creating financial transactions.

## 2. Baseline Commit and Branch
- **Baseline commit:** `e660e2a` (`main` after Phase 14 fast-forward merge)
- **Active branch:** `upgrade/15-ocr-voice`
- **Target roadmap commit:** `feat(input): complete secure OCR and voice transaction entry`

## 3. Initial Findings
1. **Fabricated Amounts & Fake Merchants in Backend Parsers (`server/ai_ml.ts`):**
   - `parseReceiptData` initialized `merchant = 'Cafe Coffee Day'`, `totalAmount = 450`, `taxAmount = 22.5`, `items = [{ name: 'General Purchase Item', price: 450 }]`, and hardcoded `confidence: 88` even when no text was provided.
   - `parseVoiceExpense` returned `amount: amount || 250`, fabricating a `250` expense whenever speech input was noisy or lacked a monetary amount.
2. **Silent Sample Substitution on Image OCR Failure (`ReceiptScannerModal.tsx`):** When Tesseract.js failed on an unreadable or invalid image, `processImageLocally` silently loaded `SAMPLE_RECEIPTS[0]` (`Cafe Coffee Day ₹485`), risking accidental entry of fabricated transactions.
3. **8500% OCR Confidence Display Bug (`ReceiptsVaultView.tsx`):** `receiptsRoutes.ts` stored `ocrConfidence` on a `0–100` integer scale (`85`, `< 70` = `NEEDS_REVIEW`), whereas `ReceiptsVaultView.tsx` checked `rc.ocrConfidence < 0.7` and multiplied by `100` (`Math.round(rc.ocrConfidence * 100)%`), rendering `8500%` and never flagging low-confidence receipts.
4. **In-Memory-Only Transaction Creation on Receipt Link (`server/routes/receiptsRoutes.ts`):** `POST /api/receipts/:id/link` (`createNewTransaction: true`) mutated only `db.transactions` and `db.updateAccountBalance` in memory without persisting to PostgreSQL, lacked idempotency and review-confirmation enforcement for `NEEDS_REVIEW` receipts, and failed to clear `transactions.receipt_id` in PostgreSQL on unlink/delete.
5. **Legacy Light-Only UI & Hardcoded Currency:** `ReceiptsVaultView.tsx`, `ReceiptScannerModal.tsx`, and `VoiceExpenseModal.tsx` used light-only classes, hardcoded `₹`, native `alert()` / `window.confirm()`, decorative `Sparkles` icons, and lacked account selection and explicit confirmation checkboxes.

## 4. Files Changed
- `server/ai_ml.ts` — Rewrote `parseReceiptData` and `parseVoiceExpense` deterministic fallbacks and Gemini prompts: zero fabricated amounts/merchants, honest `15–98%` confidence scoring, `isLowConfidence`, `needsReview`, `warnings`, `detectedCurrency`, comma-formatted number parsing, and relative date handling (`yesterday`/`today`).
- `server/routes/receiptsRoutes.ts` — Made all endpoints PostgreSQL/SQLite authoritative: accepts pre-extracted local Tesseract fields alongside AES-256-GCM encrypted attachments (`storeEncryptedPrivateFile`), enforces `400 REVIEW_CONFIRMATION_REQUIRED` when linking `NEEDS_REVIEW` receipts without `confirmedReview: true`, enforces `400 INVALID_RECEIPT_AMOUNT` and `409 ACCOUNT_ARCHIVED`, uses idempotent `adapter.createTransactionAtomic(...)` on transaction creation, issues 60-second expiring attachment download tokens, and permanently deletes both DB row and encrypted private file while clearing `transactions.receipt_id`.
- `src/lib/ocr/receiptParser.ts` — Improved `DD/MM/YYYY` vs. `MM/DD/YYYY` date disambiguation with calendar date validation, calibrated low-confidence thresholds (`< 70%` or zero total), and prevented empty/noisy inputs from appearing high confidence.
- `src/lib/api.ts` & `src/types.ts` — Updated `ReceiptRecord` (`currency`, `paymentMethod`, `privateFileId`, `hasAttachment`), upgraded `uploadReceipt` and `linkReceipt` (with `confirmedReview` & `Idempotency-Key`), and added `getReceiptDownloadToken`.
- `src/components/receipts/ReceiptsVaultView.tsx` — Rebuilt in Phase 06 dark/light design tokens with 5 MB PNG/JPEG/WebP/PDF validation, local Tesseract.js OCR progress bar, manual text/fields entry modal, accurate `0–100%` confidence badges, 60-second token encrypted proof viewer, review/edit modal, mandatory review-confirmation checkbox in link modal, and accessible permanent delete dialog.
- `src/components/transactions/ReceiptScannerModal.tsx` — Rebuilt in Phase 06 dark/light tokens, removed silent sample-receipt fallback on OCR failure, enforced strict 5 MB image validation, added destination account selector, optional encrypted Vault archival, and explicit confirmation checkbox before posting.
- `src/components/transactions/VoiceExpenseModal.tsx` — Rebuilt in Phase 06 dark/light tokens with clean microphone/AudioContext/SpeechRecognition lifecycle cleanup, clear `Denied`/`Unavailable`/`Manual Fallback` telemetry, manual text & manual form entry fallbacks, low-confidence noisy-input warning, account selection, and mandatory confirmation checkbox.
- `package.json` — Bumped version to `3.0.0-phase15` and added `"test:ocr-voice"`.
- `tests/unit/ocr-voice-parsing.test.ts` *(new)* — Unit tests for client/server receipt OCR and voice NLP parsers, empty/noisy low-confidence guards, and zero fabrication guarantees.
- `tests/integration/ocr-voice.test.ts` *(new)* — PostgreSQL integration suite covering invalid executable & >5 MB uploads, encrypted private storage, `400 REVIEW_CONFIRMATION_REQUIRED`, `400 INVALID_RECEIPT_AMOUNT`, field corrections, 60-second expiring attachment download, IDOR `404` isolation, atomic ledger transaction + account debit, permanent deletion, and clear vs. noisy voice parsing.
- `tests/e2e/ocr-voice-entry.spec.ts` *(new)* — Playwright E2E verifying invalid file rejection, low-confidence vs. clear receipt cards, denied browser `getUserMedia` (`NotAllowedError`) flow, noisy speech blocking, manual text entry fallback & confirmation, dark/light themes, and `390×844` mobile layout.

## 5. Implementation Details
- **Zero Automatic Posting from Uncertain Input:** Uploading a receipt stores only the encrypted attachment and extracted metadata in the Vault; posting a ledger transaction requires an explicit user confirmation step (`confirmedReview: true` + `amount > 0`) in both `ReceiptsVaultView`, `ReceiptScannerModal`, and `VoiceExpenseModal`.
- **Microphone & Browser Fallback Discipline:** `VoiceExpenseModal` tracks hardware microphone state (`idle`, `requesting`, `granted`, `denied`, `unavailable`, `listening`, `error`) separately from browser `SpeechRecognition` state (`unsupported`, `not-allowed`, `network-error`, `listening`, `ended`), cleans up all `MediaStream` tracks, `AudioContext`, and animation frames on stop/close/unmount, and always offers direct manual text parsing and direct manual form entry.

## 6. Database Migration Details
- No new schema migration was required; Phase 15 leverages the existing PostgreSQL `receipts` and `private_files` tables (including `currency`, `private_file_id`, `ocr_confidence`, `processing_status`, and RLS policies from migrations `001`–`014`). Current migration version remains `'014'`.

## 7. Security Findings and Resolutions
- **Upload Magic-Byte & Size Defense:** Executable/disguised files (e.g. `MZ` header with `.png` MIME) are rejected with `400 UNSUPPORTED_FILE_TYPE`; files exceeding 5 MB are rejected with `400 FILE_TOO_LARGE` both client-side and server-side.
- **Private Encrypted Storage & Expiring Download Tokens:** Receipt images are encrypted at rest via AES-256-GCM in `private_files` and never returned inline in list/detail JSON responses; downloads require authenticated short-lived (60s) tokens scoped to owner user ID.
- **Tenant Isolation & Consent Enforcement:** Cross-user access to receipt metadata, download tokens, linking, and deletion returns `404`; withdrawn `ocrProcessing` or `voiceProcessing` consent returns `403 CONSENT_WITHDRAWN`.

## 8. Exact Test Commands and Results
| Command / Suite | Result |
|---|---|
| `npm run format:check` | **PASS** |
| `npm run typecheck` (`tsc --noEmit`) | **PASS** (0 errors) |
| `npx eslint --quiet .` | **PASS** (0 errors) |
| `npm run build` | **PASS** (`vite build` + `esbuild`) |
| `npm run test:unit` | **PASS** (15 files, 63/63 tests) |
| `npm run test:api` | **PASS** (7/7 tests) |
| `npx tsx server/voice_acceptance_test.ts` | **PASS** (26/26 assertions) |
| `npm run test:e2e` | **PASS** (18/18 Playwright specs) |
| `DATABASE_URL=... npm run test:ocr-voice` (PG 14.20) | **PASS** (1/1 comprehensive test) |
| `DATABASE_URL=... npm run test:import` (PG 14.20) | **PASS** (1/1) |
| `DATABASE_URL=... npm run test:loans` (PG 14.20) | **PASS** (1/1) |
| `DATABASE_URL=... npm run test:recurring` (PG 14.20) | **PASS** (1/1) |
| `DATABASE_URL=... npm run test:planning` (PG 14.20) | **PASS** (2/2) |
| `DATABASE_URL=... npm run test:transactions` (PG 14.20) | **PASS** (2/2) |
| `DATABASE_URL=... npm run test:accounts` (PG 14.20) | **PASS** (1/1) |
| `DATABASE_URL=... npm run test:dashboard` (PG 14.20) | **PASS** (2/2) |
| `DATABASE_URL=... npm run test:privacy` (PG 14.20) | **PASS** (6/6) |
| `DATABASE_URL=... npm run test:db-integrity` (PG 14.20) | **PASS** (7/7) |
| `DATABASE_URL=... npm run test:auth-security` (PG 14.20) | **PASS** (6/6) |
| `DATABASE_URL=... npm run test:api-security` (PG 14.20) | **PASS** (6/6) |
| `DATABASE_URL=... npm run test:pg` (PG 14.20) | **PASS** (36/36) |
| `DATABASE_URL=... npm test` (PG 14.20) | **PASS** (35/35) |
| `DATABASE_URL=... npm run test:crud` (PG 14.20) | **PASS** (79/79) |
| `DATABASE_URL=... npm run test:vercel` (PG 14.20) | **PASS** (12/12) |

## 9. Browser Screenshots
All 4 captured screenshots in `docs/audits/screenshots/phase-15/` were visually inspected via `read_file`:
- `docs/audits/screenshots/phase-15/receipt-vault-dark.png` — `1440×900` dark Receipt Vault showing Encrypted Vault notice, single-line header action buttons, 4 KPIs, low-confidence (`35%`, `Needs Review`) card vs. verified (`90%`, `$58.90`, `Tax: $3.40`) card.
- `docs/audits/screenshots/phase-15/voice-review-dark.png` — Voice & Text Expense Entry modal showing `Microphone: Denied` status alongside manual text fallback verification (`$42.50`, `Trader Joes`, `Groceries`, `95% Confidence`, checked confirmation box).
- `docs/audits/screenshots/phase-15/receipt-vault-light.png` — `1440×900` light mode verification with clean contrast and single-line header controls.
- `docs/audits/screenshots/phase-15/receipt-vault-mobile-light.png` — `390×844` mobile layout with zero horizontal overflow.

Visual critique caught and fixed 1 layout detail before completion: added `shrink-0` to the Receipt Vault desktop header button group so `Paste Text / Manual` and `Upload Receipt` sit cleanly side by side on a single row.

## 10. Remaining Risks
- Browser `SpeechRecognition` availability depends on vendor browser support (Chromium/Safari vs. Firefox) and online speech engines; manual text parsing and direct manual form entry are always available as first-class fallbacks.
- PDF receipts are securely encrypted and stored in the Vault with server text/manual entry rather than client-side rasterized OCR (Tesseract.js runs natively on PNG/JPEG/WebP images).

## 11. Blockers and Unavailable Integrations
- Cloud vision OCR (Gemini Vision) is strictly opt-in behind both server `GEMINI_API_KEY` configuration and user `aiPersonalization` privacy consent; local on-device Tesseract.js + deterministic parsing operate with zero external API dependencies.

## 12. Acceptance Criteria Status
- [x] Tesseract.js OCR extracts merchant, date, amount, tax, and currency with accurate `0–100%` confidence indicators.
- [x] Zero fabricated amounts/merchants and zero fake sample fallback when OCR or voice input is empty/noisy.
- [x] Mandatory user confirmation required before creating financial transactions from OCR or speech output.
- [x] Strict upload validation (PNG/JPEG/WebP/PDF magic bytes, 5 MB cap), AES-256-GCM private storage, expiring download tokens, and permanent deletion verified in PostgreSQL.
- [x] Microphone permission denial (`NotAllowedError`), unsupported speech recognition, noisy speech, and manual text/form fallback verified in real browser E2E tests.
- [x] All unit, voice acceptance, PostgreSQL integration, CRUD, Vercel, and Playwright E2E suites passing 100%.

## 13. Git Commit Hash
- Committed on `upgrade/15-ocr-voice` as `feat(input): complete secure OCR and voice transaction entry` and fast-forward merged into local `main` (see `git log -1`).

## 14. Rollback Procedure
```bash
git checkout main
git reset --hard e660e2a
```
No database schema rollback is required because migration version remains `'014'`.

## 15. Recommended Next Phase
- Proceed to **Phase 16 (`upgrade/16-currency-calendar`)**: Documented FX exchange-rate provider with timestamps, cache expiration, stale-rate indicators (never fabricating live rates), original currency preservation, financial calendar views, due dates, reminders, timezone-accurate all-day events, and RFC 5545 ICS export.
