import React from 'react';
import { ArrowLeft, AlertCircle } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

export const TermsOfServiceView: React.FC = () => {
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
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">Terms of Service</h1>
          <p className="text-xs text-slate-500">Document Version: 3.0.0 • Last Updated: Phase 05 Privacy &amp; Data Protection Review</p>
        </div>
      </div>

      <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-3">
        <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
        <div>
          <span className="font-semibold">Prototype &amp; Legal Review Disclosure:</span>
          <p className="text-amber-800 mt-0.5 leading-relaxed">
            These Terms describe the actual operational scope of CipherLedger AI. Items enclosed in square brackets require
            confirmation and legal review by the operator&apos;s legal counsel before commercial operation.
          </p>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-8 space-y-8 text-xs text-slate-700 leading-relaxed">
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">1. Acceptance of Terms</h2>
          <p>
            By registering an account, accessing, or using the CipherLedger platform (the &quot;Service&quot;), you agree to
            these Terms of Service. If you do not agree, discontinue use of the Service.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">2. Scope of Service &amp; Simulated Modules</h2>
          <p>
            CipherLedger provides personal finance bookkeeping, transaction tracking, budget management, savings goals,
            bills, subscriptions, loan calculators, and statistical financial insights.
          </p>
          <p className="bg-slate-50 p-3 rounded-lg border border-slate-200/80 font-mono text-[11px] text-slate-600">
            DISCLOSURE: The Synthetic Bank Sandbox and KYC Demonstration modules are simulated workflows only.
            CipherLedger does not connect to live bank accounts, transfer real money, or perform regulated government identity verification.
            Users must not upload real Aadhaar, PAN, or live banking credentials.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">3. Non-Fiduciary &amp; Non-Advisory Disclaimer</h2>
          <p>
            Statistical forecasts, anomaly alerts, budget suggestions, and AI assistant responses are generated from user-supplied
            records for informational purposes only. CipherLedger is not a licensed bank, registered investment advisor, broker-dealer,
            or tax professional. Always verify financial decisions independently.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">4. Account Security &amp; Credentials</h2>
          <p>
            CipherLedger protects accounts using Argon2id password hashing, <code className="font-mono">HttpOnly</code> session cookies,
            CSRF protection, and optional RFC 6238 TOTP multi-factor authentication with single-use recovery codes. You are responsible
            for protecting your password, authenticator device, and recovery codes, and for revoking unrecognized sessions promptly.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">5. Local Cryptographic Audit Log</h2>
          <p>
            Supported financial actions generate SHA-256 hashes recorded in a local Merkle hash chain to detect accidental or unauthorized
            modifications. This mechanism operates locally within the application database and does not represent a public decentralized
            blockchain network.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">6. Limitation of Liability</h2>
          <p>
            To the extent permitted by applicable law, the Service is provided &quot;as is&quot; without warranties of uninterrupted
            availability or forecast accuracy. The maintainers are not liable for financial losses arising from reliance on automated
            estimates or user-entered data inaccuracies.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">7. Account Termination &amp; Data Deletion</h2>
          <p>
            You may export your financial records or permanently delete your account and associated off-chain records at any time from
            Security &amp; Privacy settings after re-authenticating.
          </p>
        </section>

        <section className="pt-4 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>Legal Contact: [Pending Owner / Legal Counsel Designation]</span>
          <span>Governing Jurisdiction: [Pending Operator Legal Confirmation]</span>
        </section>
      </div>
    </div>
  );
};
