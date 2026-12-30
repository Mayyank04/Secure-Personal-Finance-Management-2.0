import { z } from 'zod';

export const privacySettingsSchema = z
  .object({
    aiPersonalizationConsent: z.boolean().optional(),
    dataSharingConsent: z.boolean().optional(),
    analyticsPermission: z.boolean().optional(),
    blockchainAuditConsent: z.boolean().optional(),
    aiPersonalization: z.boolean().optional(),
    aiProcessing: z.boolean().optional(),
    analytics: z.boolean().optional(),
    dataSharing: z.boolean().optional(),
    ocrProcessing: z.boolean().optional(),
    voiceProcessing: z.boolean().optional(),
  })
  .strict();

export const onboardingSchema = z
  .object({
    preferredCurrency: z.enum(['INR', 'USD', 'EUR', 'GBP']).optional(),
    monthlyIncomeRange: z.string().trim().max(64).optional(),
    majorCategories: z.array(z.string().trim().max(64)).max(25).optional(),
    budgetThresholds: z
      .object({
        normalWarning: z.number().min(1).max(100),
        highWarning: z.number().min(1).max(100),
        critical: z.number().min(1).max(150),
      })
      .optional(),
    privacySettings: privacySettingsSchema.optional(),
  })
  .strict();

export const blockchainVerifySchema = z.object({
  transactionId: z.string().trim().min(1, 'transactionId is required.').max(128),
});

export const recurringCreateSchema = z.object({
  merchant: z.string().trim().min(1, 'Merchant is required.').max(128),
  description: z.string().trim().max(256).optional(),
  amount: z.coerce.number().positive('Amount must be greater than 0.').max(1e9),
  frequency: z.enum(['WEEKLY', 'MONTHLY', 'ANNUAL']).optional().default('MONTHLY'),
  category: z.string().trim().max(64).optional().default('Subscriptions'),
  nextDueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'nextDueDate must be YYYY-MM-DD.')
    .optional(),
});

export const recurringActionSchema = z.object({
  status: z.enum(['ACTIVE', 'PAUSED', 'CANCELLED']),
});

export const anomalyActionSchema = z.object({
  status: z
    .enum([
      'CONFIRMED_NORMAL',
      'CONFIRMED_FRAUD',
      'CONFIRMED_SUSPICIOUS',
      'REPORTED',
      'DISMISSED',
      'CORRECTED_CATEGORY',
      'UNDER_REVIEW',
    ])
    .optional()
    .default('CONFIRMED_NORMAL'),
  correctedCategory: z.string().trim().max(64).optional(),
  notes: z.string().trim().max(500).optional(),
});

export const chatMessageSchema = z.object({
  message: z.string().trim().min(1, 'Message query is required.').max(4000),
  useExternalAi: z.boolean().optional().default(false),
});

export const chatConfirmActionSchema = z.object({
  proposalId: z.string().trim().min(1, 'proposalId is required.').max(64),
  confirmed: z.boolean(),
});

export const voiceParseSchema = z.object({
  transcript: z.string().trim().min(1, 'Audio transcript text is required.').max(2000),
});

export const categorizePreviewSchema = z.object({
  description: z.string().max(500).optional().default(''),
  amount: z.coerce.number().min(0).max(1e9).optional().default(0),
  type: z.enum(['INCOME', 'EXPENSE']).optional().default('EXPENSE'),
});

export const whatIfSimulateSchema = z.object({
  scenarioName: z.string().trim().max(128).optional(),
  amount: z.coerce.number().positive().max(1e9).optional().default(20000),
  category: z.string().trim().max(64).optional().default('Shopping'),
  isRecurring: z.boolean().optional().default(false),
});

export const aiCategoryFeedbackSchema = z.object({
  description: z.string().trim().min(1).max(500),
  userCategory: z.string().trim().min(1).max(64),
  originalPrediction: z.string().trim().max(64).optional(),
});

export const aiAnomalyFeedbackSchema = z.object({
  anomalyId: z.string().trim().min(1).max(128),
  decision: z.string().trim().min(1).max(64),
  notes: z.string().trim().max(500).optional(),
});

export const retentionPolicySchema = z
  .object({
    retentionDays: z.coerce.number().int().min(30).max(3650),
  })
  .strict();

export const consentWithdrawSchema = z
  .object({
    scopes: z
      .array(
        z.enum([
          'aiPersonalizationConsent',
          'dataSharingConsent',
          'analyticsPermission',
          'ocrProcessing',
          'voiceProcessing',
          'all',
        ])
      )
      .min(1)
      .optional(),
  })
  .strict();

export const tamperSandboxSchema = z
  .object({
    scenario: z.enum(['MODIFIED_AMOUNT', 'MISSING_BLOCK', 'REORDERED_RECORDS', 'INVALID_HASH']),
  })
  .strict();

export const ledgerCheckpointSchema = z
  .object({
    externalReference: z.string().trim().max(240).optional(),
  })
  .strict();
