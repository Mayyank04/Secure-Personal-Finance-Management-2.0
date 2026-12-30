import React from 'react';
import { ShieldCheck, ArrowLeft, Database, Key, Lock, EyeOff, FileCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

export const PrivacyPolicyView: React.FC = () => {
  const { setActiveTab } = useAuth();

  return (
    <div className="space-y-6 pb-16 max-w-4xl mx-auto">
      <div className="flex items-center gap-3">
        <button
          onClick={() => setActiveTab('dashboard')}
          className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition-colors"
          title="Return to Dashboard"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">Privacy Policy</h1>
          <p className="text-xs text-slate-500">Document Version: 3.0.0 • Last Updated: Phase 05 Privacy &amp; Data Protection Review</p>
        </div>
      </div>

      <div className="p-4 rounded-xl bg-slate-100 border border-slate-200 text-xs text-slate-800 flex items-start gap-3">
        <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
        <div>
          <span className="font-semibold">Architectural Privacy Notice:</span>
          <p className="text-slate-600 mt-0.5 leading-relaxed">
            CipherLedger separates personal financial records (stored in tenant-isolated PostgreSQL tables with AES-256-GCM encryption
            for sensitive fields and private attachments) from its local SHA-256 Merkle audit log. No raw names, passwords, MFA secrets,
            or unmasked identity numbers are recorded in the cryptographic audit chain.
          </p>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-8 space-y-8 text-xs text-slate-700 leading-relaxed">
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">1. Information We Collect &amp; Data Minimization</h2>
          <p>We collect only the information required to operate personal financial tracking:</p>
          <ul className="list-disc pl-5 space-y-1 text-slate-600">
            <li><strong>Account Credentials:</strong> Display name, email address, and memory-hard Argon2id password hashes (RFC 9106, with automatic upgrade for legacy PBKDF2 hashes). Session tokens are stored strictly as SHA-256 digests and issued via <code className="font-mono">HttpOnly</code> cookies.</li>
            <li><strong>Financial Records:</strong> User-entered or imported accounts, transactions, budgets, savings goals, bills, subscriptions, and loans stored with exact numeric arithmetic.</li>
            <li><strong>Private File Attachments:</strong> Receipt images and optional demonstration uploads (PNG, JPEG, WebP, PDF up to 5 MB) validated by file signature, encrypted at rest with AES-256-GCM, and served exclusively via short-lived (60-second) expiring download tokens.</li>
            <li><strong>Simulated KYC Demonstration:</strong> The KYC module is an academic demonstration workflow only. Regulated government identifiers such as Aadhaar and PAN numbers are actively rejected under our data-minimization policy. Do not enter real government IDs.</li>
            <li><strong>Security &amp; Audit Logs:</strong> Login timestamps, trusted client IP addresses, user-agent strings, and consent-change events. Sensitive credentials and PII patterns are redacted from server logs.</li>
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">2. Encryption, Isolation &amp; Access Controls</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-emerald-700" />
                Tenant Isolation &amp; RLS
              </div>
              <p className="text-[11px] text-slate-500">
                Production records are stored in PostgreSQL with tenant-scoped queries, composite ownership foreign keys, and Row-Level Security (RLS) policies on user-owned tables.
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                <Key className="w-3.5 h-3.5 text-emerald-700" />
                Authenticated Field &amp; File Encryption
              </div>
              <p className="text-[11px] text-slate-500">
                MFA TOTP secrets, simulated KYC fields, and uploaded receipt attachments are encrypted at rest with AES-256-GCM using domain-separated HKDF-derived keys.
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                <EyeOff className="w-3.5 h-3.5 text-emerald-700" />
                AI PII Redaction &amp; Consent Gates
              </div>
              <p className="text-[11px] text-slate-500">
                Before optional external AI requests are sent, names, emails, phone numbers, card numbers, UPI handles, and government ID patterns are stripped server-side. Withdrawing AI consent immediately disables AI processing.
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-emerald-700" />
                Local SHA-256 Audit Chain
              </div>
              <p className="text-[11px] text-slate-500">
                Transaction integrity digests are chained locally using SHA-256 Merkle roots. This is a local cryptographic audit log, not a public or decentralized blockchain network.
              </p>
            </div>
          </div>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">3. Third-Party Processors (When Configured)</h2>
          <p>Depending on deployment configuration, CipherLedger may transmit minimal data to:</p>
          <ul className="list-disc pl-5 space-y-1 text-slate-600">
            <li><strong>Managed PostgreSQL Hosting (e.g., Supabase / Neon):</strong> Primary encrypted-in-transit database persistence for production deployments.</li>
            <li><strong>Vercel Hosting:</strong> Serverless runtime and static frontend delivery over HTTPS.</li>
            <li><strong>Google Gemini API (Optional):</strong> Only invoked if <code className="font-mono">GEMINI_API_KEY</code> is configured by the operator and the user has enabled AI Personalization consent. All text prompts pass through server-side PII redaction before transmission.</li>
            <li><strong>Transactional Email Provider (Optional, e.g., Resend or Webhook):</strong> Used exclusively to deliver verification and password-reset emails when configured.</li>
          </ul>
          <p className="text-slate-500 pt-1">
            We do not sell personal financial records or share user data with advertising brokers.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">4. Retention Controls, Consent Withdrawal &amp; User Rights</h2>
          <ul className="list-disc pl-5 space-y-1 text-slate-600">
            <li><strong>Purpose-Specific Consent:</strong> You can grant or withdraw consent independently for AI Personalization, OCR receipt parsing, voice parsing, telemetry analytics, and third-party data sharing at any time in Security &amp; Privacy settings.</li>
            <li><strong>Configurable Retention:</strong> You can configure retention windows (30 to 3,650 days) and trigger immediate cleanup of expired sessions, expired tokens, expired private files, and aged read notifications.</li>
            <li><strong>Personal Data Export:</strong> You can download a JSON export of your account records using your authenticated session or a 5-minute expiring export ticket. Raw password hashes, MFA secrets, and unmasked ID numbers are excluded.</li>
            <li><strong>Permanent Account Deletion:</strong> Deleting your account (after password and MFA re-authentication) permanently purges your user record, profile, financial records, private encrypted files, audit events, and active sessions from the database.</li>
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">5. Operator &amp; Legal Review Placeholders</h2>
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <FileCheck className="w-3.5 h-3.5 text-amber-700" />
              Items Pending Owner / Legal Counsel Confirmation
            </div>
            <p className="text-[11px] leading-relaxed">
              This repository is an independent software prototype and does not claim third-party compliance certifications (such as SOC 2, ISO 27001, or PCI-DSS). Before commercial launch, the operator must populate legal entity details, registered jurisdiction, and a monitored privacy contact address.
            </p>
          </div>
        </section>

        <section className="pt-4 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>Data Protection Contact: [Pending Owner / Legal Counsel Designation]</span>
          <span>Operating Entity: [Pending Legal Entity Registration]</span>
        </section>
      </div>
    </div>
  );
};
