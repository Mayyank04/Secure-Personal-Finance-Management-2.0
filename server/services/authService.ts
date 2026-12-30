import type { User, UserProfile } from '../types.js';

export function normalizeEmail(email: string): string {
  return email.toLowerCase().trim();
}

const VALID_PROFILE_CURRENCIES = new Set(['INR', 'USD', 'EUR', 'GBP'] as const);
type ProfileCurrency = 'INR' | 'USD' | 'EUR' | 'GBP';

export function buildDefaultProfile(userId: string, preferredCurrency = 'INR'): UserProfile {
  const normalizedCurrency = preferredCurrency.toUpperCase();
  const safeCurrency: ProfileCurrency = VALID_PROFILE_CURRENCIES.has(
    normalizedCurrency as ProfileCurrency
  )
    ? (normalizedCurrency as ProfileCurrency)
    : 'INR';

  return {
    userId,
    preferredCurrency: safeCurrency,
    monthlyIncomeRange: '₹50,000 - ₹100,000',
    majorCategories: ['Food', 'Groceries', 'Transport', 'Rent', 'Subscriptions', 'Utilities'],
    budgetThresholds: { normalWarning: 70, highWarning: 90, critical: 100 },
    privacySettings: {
      aiPersonalizationConsent: true,
      dataSharingConsent: false,
      analyticsPermission: true,
      blockchainAuditConsent: true,
    },
    onboardingCompleted: false,
  };
}

export function toPublicUser(user: User, includeLastLogin = false) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    mfaEnabled: user.mfaEnabled,
    isEmailVerified: user.isEmailVerified,
    ...(includeLastLogin ? { lastLoginAt: user.lastLoginAt } : {}),
  };
}
