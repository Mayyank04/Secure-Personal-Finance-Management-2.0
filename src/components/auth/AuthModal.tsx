import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  ShieldCheck,
  Lock,
  Mail,
  User,
  KeyRound,
  AlertTriangle,
  CheckCircle2,
  X,
  ArrowRight,
  Eye,
  EyeOff,
  RefreshCw,
  FlaskConical,
  Check,
  Circle,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { api } from '../../lib/api';
import { Button, StatusBadge } from '../ui';
import { useFocusTrap } from '../../hooks/useFocusTrap';

const SIGNUP_DRAFT_KEY = 'cl_signup_draft';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface PasswordRule {
  id: string;
  label: string;
  met: boolean;
}

function evaluatePasswordRules(password: string): PasswordRule[] {
  return [
    { id: 'len', label: 'At least 8 characters', met: password.length >= 8 },
    { id: 'upper', label: 'One uppercase letter (A–Z)', met: /[A-Z]/.test(password) },
    { id: 'lower', label: 'One lowercase letter (a–z)', met: /[a-z]/.test(password) },
    { id: 'num', label: 'One number (0–9)', met: /\d/.test(password) },
    {
      id: 'sym',
      label: 'One special character (!@#$...)',
      met: /[^A-Za-z0-9]/.test(password),
    },
  ];
}

function readSignupDraft(): { name: string; email: string; currency: string } {
  try {
    const raw = window.sessionStorage.getItem(SIGNUP_DRAFT_KEY);
    if (!raw) return { name: '', email: '', currency: 'INR' };
    const parsed = JSON.parse(raw);
    return {
      name: typeof parsed?.name === 'string' ? parsed.name : '',
      email: typeof parsed?.email === 'string' ? parsed.email : '',
      currency:
        parsed?.currency && ['INR', 'USD', 'EUR', 'GBP'].includes(parsed.currency)
          ? parsed.currency
          : 'INR',
    };
  } catch {
    return { name: '', email: '', currency: 'INR' };
  }
}

export const AuthModal: React.FC = () => {
  const {
    isAuthModalOpen,
    setIsAuthModalOpen,
    authModalMode,
    setAuthModalMode,
    authActionToken,
    setAuthActionToken,
    isAuthenticated,
    login,
    completeMfa,
    register,
    enterDemoMode,
    refreshProfile,
  } = useAuth();
  const { pushToast } = useTheme();

  const [name, setName] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [currency, setCurrency] = useState<string>('INR');

  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState<boolean>(false);

  const [mfaCode, setMfaCode] = useState<string>('');
  const [mfaTicket, setMfaTicket] = useState<string>('');
  const [mfaInputMode, setMfaInputMode] = useState<'totp' | 'recovery'>('totp');
  const [showMfaStep, setShowMfaStep] = useState<boolean>(false);

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isDemoLoading, setIsDemoLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState<boolean>(false);

  // Forgot / Reset Password state
  const [forgotDispatched, setForgotDispatched] = useState<boolean>(false);
  const [resetTokenInput, setResetTokenInput] = useState<string>('');
  const [resetCompletedMessage, setResetCompletedMessage] = useState<string | null>(null);

  // Email Verification state
  const [verifyTokenInput, setVerifyTokenInput] = useState<string>('');
  const [verifyStatus, setVerifyStatus] = useState<
    'idle' | 'verifying' | 'verified' | 'error'
  >('idle');
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);
  const [isResendingVerify, setIsResendingVerify] = useState<boolean>(false);
  const [resendNotice, setResendNotice] = useState<string | null>(null);
  const autoVerifiedTokenRef = useRef<string | null>(null);
  const modalCardRef = useRef<HTMLDivElement>(null);

  // Hydrate signup draft (non-sensitive fields only) when opening signup
  useEffect(() => {
    if (!isAuthModalOpen) return;
    setError(null);
    setErrorCode(null);
    setCanRetry(false);
    setShowPassword(false);
    setShowConfirmPassword(false);

    if (authModalMode === 'signup') {
      const draft = readSignupDraft();
      if (draft.name) setName((prev) => prev || draft.name);
      if (draft.email) setEmail((prev) => prev || draft.email);
      if (draft.currency) setCurrency(draft.currency);
    } else if (authModalMode === 'reset') {
      setResetCompletedMessage(null);
      if (authActionToken) {
        setResetTokenInput(authActionToken);
      }
    } else if (authModalMode === 'verify-email') {
      setResendNotice(null);
      if (authActionToken) {
        setVerifyTokenInput(authActionToken);
      }
    }
  }, [isAuthModalOpen, authModalMode, authActionToken]);

  // Persist non-secret signup draft so interrupted registration preserves name/email/currency
  useEffect(() => {
    if (!isAuthModalOpen || authModalMode !== 'signup') return;
    try {
      if (name || email) {
        window.sessionStorage.setItem(
          SIGNUP_DRAFT_KEY,
          JSON.stringify({ name, email, currency })
        );
      }
    } catch {
      // ignore storage errors
    }
  }, [isAuthModalOpen, authModalMode, name, email, currency]);

  const executeEmailVerification = useCallback(
    async (rawToken: string) => {
      const cleaned = rawToken.trim();
      if (!cleaned) {
        setVerifyStatus('error');
        setVerifyMessage('Please paste the verification token from your email.');
        return;
      }
      setVerifyStatus('verifying');
      setVerifyMessage(null);
      setError(null);
      setErrorCode(null);
      setCanRetry(false);
      try {
        const res = await api.verifyEmail(cleaned);
        setVerifyStatus('verified');
        setVerifyMessage(res.message || 'Your email address has been verified.');
        setAuthActionToken(null);
        if (isAuthenticated) {
          await refreshProfile();
        }
        pushToast({
          title: 'Email verified',
          description: 'Your email address is now confirmed.',
          variant: 'success',
        });
      } catch (err: unknown) {
        const e = err as { message?: string; code?: string; status?: number };
        setVerifyStatus('error');
        setErrorCode(e?.code || null);
        setVerifyMessage(
          e?.message || 'This verification link is invalid, expired, or has already been used.'
        );
        setCanRetry(!e?.status || e.status >= 500);
      }
    },
    [isAuthenticated, pushToast, refreshProfile, setAuthActionToken]
  );

  // Automatically verify once per token when opened via email deep-link
  useEffect(() => {
    if (
      isAuthModalOpen &&
      authModalMode === 'verify-email' &&
      authActionToken &&
      autoVerifiedTokenRef.current !== authActionToken
    ) {
      autoVerifiedTokenRef.current = authActionToken;
      executeEmailVerification(authActionToken);
    }
  }, [isAuthModalOpen, authModalMode, authActionToken, executeEmailVerification]);

  const handleTrapClose = useCallback(() => {
    if (isLoading) return;
    setIsAuthModalOpen(false);
    setShowMfaStep(false);
    setError(null);
    setErrorCode(null);
    setCanRetry(false);
  }, [isLoading, setIsAuthModalOpen]);

  // Focus trap + Escape key handling (WCAG 2.2 AA dialog management)
  useFocusTrap(modalCardRef, isAuthModalOpen, handleTrapClose);

  if (!isAuthModalOpen) return null;

  const closeModal = handleTrapClose;

  const switchMode = (
    nextMode: 'login' | 'signup' | 'forgot' | 'reset' | 'verify-email'
  ) => {
    setAuthModalMode(nextMode);
    setShowMfaStep(false);
    setError(null);
    setErrorCode(null);
    setCanRetry(false);
    setForgotDispatched(false);
    setResetCompletedMessage(null);
    setPassword('');
    setConfirmPassword('');
    setVerifyStatus('idle');
    setVerifyMessage(null);
    setResendNotice(null);
  };

  const passwordRules = evaluatePasswordRules(password);
  const passwordValid = passwordRules.every((r) => r.met);

  const classifyError = (err: unknown, fallback: string) => {
    const e = err as { message?: string; code?: string; status?: number };
    const status = e?.status ?? 0;
    const isTransient =
      status === 0 ||
      status === 502 ||
      status === 503 ||
      status === 504 ||
      e?.code === 'DATABASE_QUERY_ERROR' ||
      e?.code === 'DATABASE_INITIALIZATION_FAILED';
    setError(e?.message || fallback);
    setErrorCode(e?.code || null);
    setCanRetry(isTransient);
  };

  const runAuthSubmission = async () => {
    if (isLoading) return;
    setError(null);
    setErrorCode(null);
    setCanRetry(false);

    // Client-side validation for crisp, accessible feedback
    if (authModalMode === 'login') {
      if (showMfaStep && mfaTicket) {
        const trimmed = mfaCode.trim();
        if (!trimmed || (mfaInputMode === 'totp' && !/^\d{6}$/.test(trimmed))) {
          setError(
            mfaInputMode === 'totp'
              ? 'Enter the 6-digit numeric code from your authenticator app.'
              : 'Enter a valid single-use recovery code.'
          );
          return;
        }
      } else {
        if (!EMAIL_REGEX.test(email.trim())) {
          setError('Please enter a valid email address.');
          return;
        }
        if (!password) {
          setError('Please enter your vault password.');
          return;
        }
      }
    } else if (authModalMode === 'signup') {
      if (name.trim().length < 2) {
        setError('Please enter your full name (at least 2 characters).');
        return;
      }
      if (!EMAIL_REGEX.test(email.trim())) {
        setError('Please enter a valid email address.');
        return;
      }
      if (!passwordValid) {
        setError(
          'Password must meet all five security requirements listed below before continuing.'
        );
        return;
      }
    } else if (authModalMode === 'forgot') {
      if (!EMAIL_REGEX.test(email.trim())) {
        setError('Please enter the email address associated with your account.');
        return;
      }
    } else if (authModalMode === 'reset') {
      if (!resetTokenInput.trim()) {
        setError('Please paste the single-use reset token from your email.');
        return;
      }
      if (!passwordValid) {
        setError('New password must satisfy all five security requirements.');
        return;
      }
      if (confirmPassword !== password) {
        setError('Password confirmation does not match.');
        return;
      }
    }

    setIsLoading(true);
    try {
      if (authModalMode === 'login') {
        if (showMfaStep && mfaTicket) {
          await completeMfa({ mfaTicket, code: mfaCode.trim() });
          setShowMfaStep(false);
          setMfaTicket('');
          setMfaCode('');
          pushToast({
            title: 'Signed in with MFA',
            description: 'Your encrypted session is active.',
            variant: 'success',
          });
        } else {
          const res = await login({ email: email.trim(), password });
          if (res && res.mfaRequired && res.mfaTicket) {
            setMfaTicket(res.mfaTicket);
            setMfaCode('');
            setMfaInputMode('totp');
            setShowMfaStep(true);
          } else {
            pushToast({
              title: 'Welcome back',
              description: 'Authenticated with HttpOnly session cookie.',
              variant: 'success',
            });
          }
        }
      } else if (authModalMode === 'signup') {
        await register({ name: name.trim(), email: email.trim(), password, currency });
        pushToast({
          title: 'Account created',
          description: 'Complete the 4-step guided setup to configure your workspace.',
          variant: 'success',
        });
      } else if (authModalMode === 'forgot') {
        await api.forgotPassword(email.trim());
        setForgotDispatched(true);
      } else if (authModalMode === 'reset') {
        const result = await api.resetPassword({
          token: resetTokenInput.trim(),
          newPassword: password,
        });
        setResetCompletedMessage(
          result.message ||
            'Password updated and all prior sessions revoked. Sign in with your new password.'
        );
        setAuthActionToken(null);
        setResetTokenInput('');
        setPassword('');
        setConfirmPassword('');
      }
    } catch (err: unknown) {
      classifyError(err, 'Authentication failed. Please check your input and try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runAuthSubmission();
  };

  const handleDemoLogin = async () => {
    if (isDemoLoading || isLoading) return;
    setError(null);
    setErrorCode(null);
    setCanRetry(false);
    setIsDemoLoading(true);
    try {
      await enterDemoMode();
      pushToast({
        title: 'Isolated Demo Active',
        description: 'Exploring synthetic sandbox data separate from personal accounts.',
        variant: 'info',
      });
    } catch (err: unknown) {
      classifyError(err, 'Unable to start demo session.');
    } finally {
      setIsDemoLoading(false);
    }
  };

  const handleResendVerification = async () => {
    if (isResendingVerify) return;
    setIsResendingVerify(true);
    setResendNotice(null);
    setError(null);
    try {
      const res = await api.resendVerification();
      setResendNotice(res.message || 'A new verification link has been dispatched.');
      pushToast({
        title: 'Verification requested',
        description: res.message || 'Check your email for the fresh verification link.',
        variant: 'success',
      });
    } catch (err: unknown) {
      classifyError(err, 'Could not resend verification email.');
    } finally {
      setIsResendingVerify(false);
    }
  };

  const headerTitle =
    authModalMode === 'login'
      ? showMfaStep
        ? 'Two-Factor Verification'
        : 'Sign In to CipherLedger'
      : authModalMode === 'signup'
      ? 'Create Personal Account'
      : authModalMode === 'forgot'
      ? 'Recover Account Access'
      : authModalMode === 'reset'
      ? 'Set a New Vault Password'
      : 'Verify Email Address';

  const headerSubtitle =
    authModalMode === 'login'
      ? showMfaStep
        ? 'Enter your RFC 6238 authenticator code or single-use recovery key'
        : 'HttpOnly cookie session · Argon2id verification'
      : authModalMode === 'signup'
      ? 'Tenant-isolated workspace with zero synthetic clutter'
      : authModalMode === 'forgot'
      ? 'Single-use 15-minute recovery token · Revokes prior sessions'
      : authModalMode === 'reset'
      ? 'Completing reset revokes all active sessions across devices'
      : 'Confirm ownership of your account email address';

  const inputClassName =
    'w-full bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-md)] px-3.5 py-2.5 text-sm text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] focus:outline-none focus:border-[var(--cl-primary)] focus:ring-2 focus:ring-[var(--cl-primary-subtle)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm overflow-y-auto"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeModal();
      }}
    >
      <div
        ref={modalCardRef}
        className="relative w-full max-w-md bg-[var(--cl-surface)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-xl)] shadow-[var(--cl-shadow-lg)] overflow-hidden my-auto"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-[var(--cl-border)] bg-[var(--cl-surface-2)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-[var(--cl-primary)] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="auth-modal-title"
                className="text-sm font-semibold text-[var(--cl-text)] truncate"
              >
                {headerTitle}
              </h2>
              <p className="text-[11px] text-[var(--cl-text-muted)] truncate">
                {headerSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="Close authentication dialog"
            className="p-1.5 rounded-[var(--cl-radius-md)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-bg-elevated)] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {/* Actionable Error Alert with Retry & Contextual Recovery */}
          {error && (
            <div
              id="auth-form-error"
              role="alert"
              aria-live="assertive"
              data-testid="auth-error-alert"
              className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-[var(--cl-expense)] text-xs space-y-2.5"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{error}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-6">
                {canRetry && (
                  <button
                    type="button"
                    onClick={runAuthSubmission}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-expense-border)] text-[var(--cl-text)] text-[11px] font-semibold hover:bg-[var(--cl-surface-2)] cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                )}
                {errorCode === 'DUPLICATE_EMAIL' && (
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-border-strong)] text-[var(--cl-primary)] text-[11px] font-semibold hover:bg-[var(--cl-surface-2)] cursor-pointer"
                  >
                    Sign in with this email
                  </button>
                )}
                {(errorCode === 'MFA_TICKET_INVALID' ||
                  errorCode === 'MFA_CHALLENGE_LOCKED' ||
                  errorCode === 'MFA_TICKET_CONSUMED') && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowMfaStep(false);
                      setMfaTicket('');
                      setMfaCode('');
                      setError(null);
                      setErrorCode(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-border-strong)] text-[var(--cl-primary)] text-[11px] font-semibold hover:bg-[var(--cl-surface-2)] cursor-pointer"
                  >
                    Start Sign In Again
                  </button>
                )}
                {errorCode === 'INVALID_RESET_TOKEN' && (
                  <button
                    type="button"
                    onClick={() => switchMode('forgot')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-border-strong)] text-[var(--cl-primary)] text-[11px] font-semibold hover:bg-[var(--cl-surface-2)] cursor-pointer"
                  >
                    Request a New Reset Link
                  </button>
                )}
              </div>
            </div>
          )}

          {/* MODE: EMAIL VERIFICATION */}
          {authModalMode === 'verify-email' ? (
            <div className="space-y-4">
              {verifyStatus === 'verifying' && (
                <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex items-center gap-3 text-xs text-[var(--cl-text-secondary)]">
                  <span className="w-4 h-4 border-2 border-[var(--cl-primary)] border-t-transparent rounded-full animate-spin shrink-0" />
                  <span>Verifying single-use email confirmation token...</span>
                </div>
              )}

              {verifyStatus === 'verified' && (
                <div
                  data-testid="verify-email-success"
                  className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] space-y-3 text-xs"
                >
                  <div className="flex items-center gap-2 font-semibold text-[var(--cl-primary)]">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Email Verified</span>
                  </div>
                  <p className="text-[var(--cl-text)] leading-relaxed">{verifyMessage}</p>
                  <Button
                    variant="primary"
                    size="md"
                    className="w-full"
                    onClick={() => {
                      if (isAuthenticated) {
                        closeModal();
                      } else {
                        switchMode('login');
                      }
                    }}
                  >
                    {isAuthenticated ? 'Continue to Dashboard' : 'Sign In to Your Account'}
                  </Button>
                </div>
              )}

              {verifyStatus === 'error' && (
                <div
                  role="alert"
                  data-testid="verify-email-expired-alert"
                  className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] space-y-3 text-xs"
                >
                  <div className="flex items-start gap-2.5 text-[var(--cl-expense)]">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-semibold">Verification Link Expired or Invalid</p>
                      <p className="text-[var(--cl-text-secondary)] leading-relaxed">
                        {verifyMessage}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {isAuthenticated ? (
                      <Button
                        variant="primary"
                        size="sm"
                        isLoading={isResendingVerify}
                        onClick={handleResendVerification}
                        data-testid="resend-verification-btn"
                      >
                        Resend Verification Email
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => switchMode('login')}
                      >
                        Sign In to Request New Link
                      </Button>
                    )}
                    {canRetry && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => executeEmailVerification(verifyTokenInput)}
                      >
                        Retry Verification
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {resendNotice && (
                <div className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-xs text-[var(--cl-text)] flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[var(--cl-primary)] shrink-0 mt-0.5" />
                  <span>{resendNotice}</span>
                </div>
              )}

              {verifyStatus !== 'verified' && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    executeEmailVerification(verifyTokenInput);
                  }}
                  className="space-y-3 pt-1"
                >
                  <div>
                    <label
                      htmlFor="verify-token-input"
                      className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                    >
                      Verification Token
                    </label>
                    <input
                      id="verify-token-input"
                      type="text"
                      value={verifyTokenInput}
                      onChange={(e) => setVerifyTokenInput(e.target.value)}
                      placeholder="Paste single-use token from verification email"
                      className={`${inputClassName} font-mono text-xs`}
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="primary"
                    size="md"
                    className="w-full"
                    isLoading={verifyStatus === 'verifying'}
                    disabled={!verifyTokenInput.trim()}
                  >
                    Confirm Email Token
                  </Button>
                </form>
              )}
            </div>
          ) : authModalMode === 'forgot' && forgotDispatched ? (
            /* MODE: FORGOT DISPATCHED CONFIRMATION */
            <div
              data-testid="forgot-dispatched-panel"
              className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] space-y-3 text-xs"
            >
              <div className="flex items-center gap-2 font-semibold text-[var(--cl-primary)]">
                <CheckCircle2 className="w-4 h-4" />
                <span>Check Your Email</span>
              </div>
              <p className="text-[var(--cl-text)] leading-relaxed">
                If an account exists for <span className="font-mono">{email}</span>, a
                single-use password reset link valid for 15 minutes has been dispatched.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => switchMode('reset')}
                  data-testid="enter-reset-token-btn"
                >
                  I Have a Reset Token
                </Button>
                <Button variant="ghost" size="sm" onClick={() => switchMode('login')}>
                  Back to Sign In
                </Button>
              </div>
            </div>
          ) : authModalMode === 'reset' && resetCompletedMessage ? (
            /* MODE: RESET COMPLETE */
            <div
              data-testid="reset-complete-panel"
              className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] space-y-3 text-xs"
            >
              <div className="flex items-center gap-2 font-semibold text-[var(--cl-primary)]">
                <CheckCircle2 className="w-4 h-4" />
                <span>Password Updated</span>
              </div>
              <p className="text-[var(--cl-text)] leading-relaxed">{resetCompletedMessage}</p>
              <Button
                variant="primary"
                size="md"
                className="w-full"
                onClick={() => switchMode('login')}
              >
                Sign In with New Password
              </Button>
            </div>
          ) : (
            /* STANDARD FORMS: LOGIN / MFA / SIGNUP / FORGOT / RESET */
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              {authModalMode === 'signup' && (
                <div>
                  <label
                    htmlFor="auth-name"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                  >
                    Full Name
                  </label>
                  <div className="relative">
                    <input
                      id="auth-name"
                      type="text"
                      required
                      autoComplete="name"
                      disabled={isLoading}
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        if (error) setError(null);
                      }}
                      className={`${inputClassName} pl-9`}
                      placeholder="e.g. Sarah Jenkins"
                    />
                    <User className="w-4 h-4 text-[var(--cl-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              )}

              {authModalMode === 'reset' && (
                <div>
                  <label
                    htmlFor="auth-reset-token"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                  >
                    Single-Use Reset Token
                  </label>
                  <input
                    id="auth-reset-token"
                    type="text"
                    required
                    disabled={isLoading}
                    value={resetTokenInput}
                    onChange={(e) => {
                      setResetTokenInput(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Paste reset token from your email"
                    className={`${inputClassName} font-mono text-xs`}
                  />
                </div>
              )}

              {!showMfaStep && authModalMode !== 'reset' && (
                <div>
                  <label
                    htmlFor="auth-email"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                  >
                    Email Address
                  </label>
                  <div className="relative">
                    <input
                      id="auth-email"
                      type="email"
                      required
                      autoComplete="email"
                      aria-invalid={Boolean(error) || undefined}
                      aria-describedby={error ? 'auth-form-error' : undefined}
                      disabled={isLoading}
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (error) setError(null);
                      }}
                      className={`${inputClassName} pl-9`}
                      placeholder="name@example.com"
                    />
                    <Mail className="w-4 h-4 text-[var(--cl-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              )}

              {!showMfaStep && authModalMode !== 'forgot' && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="auth-password"
                      className="text-xs font-medium text-[var(--cl-text-secondary)]"
                    >
                      {authModalMode === 'reset' ? 'New Vault Password' : 'Vault Password'}
                    </label>
                    {authModalMode === 'login' && (
                      <button
                        type="button"
                        disabled={isLoading}
                        onClick={() => switchMode('forgot')}
                        className="text-xs text-[var(--cl-primary)] font-medium hover:underline disabled:opacity-50 cursor-pointer"
                      >
                        Forgot Password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      aria-invalid={Boolean(error) || undefined}
                      aria-describedby={error ? 'auth-form-error' : undefined}
                      autoComplete={
                        authModalMode === 'login' ? 'current-password' : 'new-password'
                      }
                      disabled={isLoading}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (error) setError(null);
                      }}
                      className={`${inputClassName} pl-9 pr-10 font-mono`}
                      placeholder="••••••••••••"
                    />
                    <Lock className="w-4 h-4 text-[var(--cl-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      aria-pressed={showPassword}
                      data-testid="toggle-password-visibility"
                      className="p-1.5 rounded-[var(--cl-radius-sm)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>

                  {/* Live Password Requirements Checklist on Signup & Password Reset */}
                  {(authModalMode === 'signup' || authModalMode === 'reset') && (
                    <ul
                      aria-label="Password strength requirements"
                      className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]"
                    >
                      {passwordRules.map((rule) => (
                        <li
                          key={rule.id}
                          className={`flex items-center gap-1.5 ${
                            rule.met
                              ? 'text-[var(--cl-primary)]'
                              : 'text-[var(--cl-text-muted)]'
                          }`}
                        >
                          {rule.met ? (
                            <Check className="w-3 h-3 shrink-0" />
                          ) : (
                            <Circle className="w-3 h-3 shrink-0 opacity-60" />
                          )}
                          <span>{rule.label}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {authModalMode === 'reset' && (
                <div>
                  <label
                    htmlFor="auth-confirm-password"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                  >
                    Confirm New Password
                  </label>
                  <div className="relative">
                    <input
                      id="auth-confirm-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      disabled={isLoading}
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        if (error) setError(null);
                      }}
                      className={`${inputClassName} pl-9 pr-10 font-mono`}
                      placeholder="Re-enter new password"
                    />
                    <Lock className="w-4 h-4 text-[var(--cl-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={
                        showConfirmPassword
                          ? 'Hide password confirmation'
                          : 'Show password confirmation'
                      }
                      aria-pressed={showConfirmPassword}
                      className="p-1.5 rounded-[var(--cl-radius-sm)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              {authModalMode === 'signup' && (
                <div>
                  <label
                    htmlFor="auth-currency"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                  >
                    Primary Operating Currency
                  </label>
                  <select
                    id="auth-currency"
                    value={currency}
                    disabled={isLoading}
                    onChange={(e) => setCurrency(e.target.value)}
                    className={inputClassName}
                  >
                    <option value="INR">INR (₹) — Indian Rupee</option>
                    <option value="USD">USD ($) — US Dollar</option>
                    <option value="EUR">EUR (€) — Euro</option>
                    <option value="GBP">GBP (£) — British Pound</option>
                  </select>
                </div>
              )}

              {/* MFA Challenge Step */}
              {showMfaStep && (
                <div className="space-y-3.5">
                  <div className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-xs text-[var(--cl-text)] flex items-start gap-2.5">
                    <KeyRound className="w-4 h-4 text-[var(--cl-primary)] shrink-0 mt-0.5" />
                    <span>
                      {mfaInputMode === 'totp'
                        ? 'Enter the current 6-digit code from your authenticator app. Each 30-second code can only be used once.'
                        : 'Enter one of your single-use 16-character recovery codes. It will be permanently invalidated after sign in.'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                    <button
                      type="button"
                      onClick={() => {
                        setMfaInputMode('totp');
                        setMfaCode('');
                      }}
                      className={`py-1.5 rounded-[var(--cl-radius-sm)] text-xs font-semibold transition-colors cursor-pointer ${
                        mfaInputMode === 'totp'
                          ? 'bg-[var(--cl-surface)] text-[var(--cl-text)] border border-[var(--cl-border)]'
                          : 'text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]'
                      }`}
                    >
                      Authenticator Code
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMfaInputMode('recovery');
                        setMfaCode('');
                      }}
                      className={`py-1.5 rounded-[var(--cl-radius-sm)] text-xs font-semibold transition-colors cursor-pointer ${
                        mfaInputMode === 'recovery'
                          ? 'bg-[var(--cl-surface)] text-[var(--cl-text)] border border-[var(--cl-border)]'
                          : 'text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]'
                      }`}
                    >
                      Recovery Code
                    </button>
                  </div>

                  <div>
                    <label
                      htmlFor="auth-mfa-code"
                      className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                    >
                      {mfaInputMode === 'totp'
                        ? '6-Digit Authenticator Code'
                        : 'Single-Use Recovery Code'}
                    </label>
                    <input
                      id="auth-mfa-code"
                      type="text"
                      inputMode={mfaInputMode === 'totp' ? 'numeric' : 'text'}
                      autoComplete="one-time-code"
                      maxLength={mfaInputMode === 'totp' ? 6 : 24}
                      disabled={isLoading}
                      value={mfaCode}
                      onChange={(e) => {
                        const val =
                          mfaInputMode === 'totp'
                            ? e.target.value.replace(/\D/g, '').slice(0, 6)
                            : e.target.value;
                        setMfaCode(val);
                        if (error) setError(null);
                      }}
                      placeholder={
                        mfaInputMode === 'totp' ? '000000' : 'XXXX-XXXX-XXXX-XXXX'
                      }
                      className={`${inputClassName} text-center tracking-widest font-mono font-bold text-base text-[var(--cl-primary)]`}
                    />
                  </div>
                </div>
              )}

              <Button
                type="submit"
                variant="primary"
                size="lg"
                className="w-full"
                isLoading={isLoading}
                rightIcon={!isLoading ? <ArrowRight className="w-4 h-4" /> : undefined}
                data-testid="auth-submit-btn"
              >
                {isLoading
                  ? authModalMode === 'signup'
                    ? 'Creating your secure account...'
                    : authModalMode === 'login'
                    ? showMfaStep
                      ? 'Verifying MFA code...'
                      : 'Signing in...'
                    : authModalMode === 'reset'
                    ? 'Updating vault password...'
                    : 'Sending recovery instructions...'
                  : authModalMode === 'login'
                  ? showMfaStep
                    ? 'Verify & Continue'
                    : 'Sign In'
                  : authModalMode === 'signup'
                  ? 'Create Account'
                  : authModalMode === 'reset'
                  ? 'Reset Vault Password'
                  : 'Send Recovery Link'}
              </Button>
            </form>
          )}

          {/* Clearly Isolated Demo Sandbox Option on Login */}
          {authModalMode === 'login' && !showMfaStep && (
            <div className="pt-3 border-t border-[var(--cl-border)] space-y-2">
              <div className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <FlaskConical className="w-3.5 h-3.5 text-[var(--cl-warning)] shrink-0" />
                    <span className="text-xs font-semibold text-[var(--cl-text)]">
                      Isolated Demo Sandbox
                    </span>
                    <StatusBadge tone="warning">Synthetic</StatusBadge>
                  </div>
                  <p className="text-[11px] text-[var(--cl-text-muted)] mt-0.5">
                    Explore sample accounts without registering. Completely isolated from real
                    users.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  isLoading={isDemoLoading}
                  onClick={handleDemoLogin}
                  data-testid="auth-modal-demo-btn"
                >
                  Enter Demo
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Footer Mode Switchers */}
        <div className="px-6 py-3.5 border-t border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-center text-xs text-[var(--cl-text-muted)]">
          {authModalMode === 'login' ? (
            <p>
              New to CipherLedger?{' '}
              <button
                type="button"
                onClick={() => switchMode('signup')}
                className="text-[var(--cl-primary)] font-semibold hover:underline cursor-pointer"
              >
                Create a free account
              </button>
            </p>
          ) : authModalMode === 'signup' ? (
            <p>
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="text-[var(--cl-primary)] font-semibold hover:underline cursor-pointer"
              >
                Sign in
              </button>
            </p>
          ) : (
            <div className="flex items-center justify-center gap-4">
              {authModalMode === 'verify-email' && isAuthenticated ? (
                <button
                  type="button"
                  onClick={closeModal}
                  className="text-[var(--cl-primary)] font-semibold hover:underline cursor-pointer"
                >
                  Return to Dashboard
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="text-[var(--cl-primary)] font-semibold hover:underline cursor-pointer"
                >
                  Back to Sign In
                </button>
              )}
              {authModalMode === 'forgot' && (
                <button
                  type="button"
                  onClick={() => switchMode('reset')}
                  className="text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:underline cursor-pointer"
                >
                  Enter reset token
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
