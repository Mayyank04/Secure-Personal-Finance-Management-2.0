import crypto from 'crypto';
import { Router, type Request } from 'express';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../database.js';
import { blockchainAdapter } from '../blockchain.js';
import { createRequestLogger } from '../core/logger.js';
import { roundMoney } from '../core/money.js';
import {
  detectAnomalies,
  detectRecurringTelemetry,
  runAiTestBenchSuite,
  parseReceiptData,
  parseVoiceExpense,
} from '../ai_ml.js';
import {
  buildAuthoritativeAnalyticsSummary,
  buildAuthoritativeCashFlowProjection,
  buildGroundedRecommendations,
  buildValidatedSpendingForecast,
  computeHonestAnalyticsEvaluation,
  detectExplainableAnomalies,
  runGroundedWhatIfSimulation,
} from '../services/financialIntelligenceService.js';
import {
  isServerGeminiKeyConfigured,
  runGroundedFinancialAssistant,
  type AuthoritativeAssistantContext,
} from '../services/aiAssistantService.js';
import { authenticate } from '../middleware/authenticate.js';
import { validateBody } from '../middleware/validate.js';
import { authRepository } from '../repositories/authRepository.js';
import { buildAuthoritativeDashboard } from '../services/dashboardService.js';
import {
  whatIfSimulateSchema,
  chatMessageSchema,
  chatConfirmActionSchema,
  voiceParseSchema,
  recurringCreateSchema,
  recurringActionSchema,
  anomalyActionSchema,
  aiCategoryFeedbackSchema,
  aiAnomalyFeedbackSchema,
} from '../validation/apiSchemas.js';
import type {
  AnomalyFeedbackDecision,
  Bill,
  BillFrequency,
  BillStatus,
  Budget,
  CategoryFeedbackRecord,
  PaymentMethod,
  SavingsGoal,
  Subscription,
  Transaction,
  TransactionCategory,
} from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
  sessionId?: string;
}

const VALID_HORIZONS = new Set(['7D', '30D', '90D']);

async function getEffectivePrivacyConsent(userId: string) {
  const profile = (await authRepository.findProfileByUserId(userId)) || db.profiles.get(userId);
  const ps = profile?.privacySettings;
  const aiPersonalization =
    ps?.aiPersonalizationConsent !== false && ps?.aiPersonalization !== false;
  const ocrProcessing = ps?.ocrProcessing !== false;
  const voiceProcessing = ps?.voiceProcessing !== false;
  return {
    aiPersonalization,
    ocrProcessing,
    voiceProcessing,
    dataSharing: Boolean(ps?.dataSharingConsent || ps?.dataSharing),
    analytics: ps?.analyticsPermission !== false && ps?.analytics !== false,
  };
}

export const dashboardAiController = Router();

const VALID_CATEGORIES = new Set<TransactionCategory>([
  'Food',
  'Groceries',
  'Transport',
  'Shopping',
  'Entertainment',
  'Bills',
  'Utilities',
  'Healthcare',
  'Education',
  'Travel',
  'Subscriptions',
  'Rent',
  'Insurance',
  'Investment',
  'Salary',
  'Freelance',
  'Other',
]);

async function loadAuthoritativeAssistantContext(
  userId: string
): Promise<AuthoritativeAssistantContext> {
  const adapter = getDatabaseAdapter();
  const isPg = adapter.provider === 'postgresql';
  const p1 = isPg ? '$1' : '?';

  const [
    profile,
    accounts,
    txPage,
    budgetRows,
    goalRows,
    billRows,
    subRows,
    loans,
    categoryFeedback,
    anomalyFeedback,
  ] = await Promise.all([
    adapter.getProfileForUser(userId),
    adapter.getAccountsForUser(userId),
    adapter.queryTransactionsPaginated(userId, {
      page: 1,
      limit: 500,
      sortBy: 'date',
      sortOrder: 'desc',
    }),
    adapter.query<Record<string, unknown>>(
      `SELECT * FROM budgets WHERE user_id = ${p1} ORDER BY month DESC;`,
      [userId]
    ),
    adapter.query<Record<string, unknown>>(
      `SELECT * FROM goals WHERE user_id = ${p1} ORDER BY created_at DESC;`,
      [userId]
    ),
    adapter.query<Record<string, unknown>>(
      `SELECT * FROM bills WHERE user_id = ${p1} ORDER BY due_date ASC;`,
      [userId]
    ),
    adapter.query<Record<string, unknown>>(
      `SELECT * FROM subscriptions WHERE user_id = ${p1} ORDER BY next_renewal_date ASC;`,
      [userId]
    ),
    adapter.getLoansForUser(userId),
    adapter.getCategoryFeedbackForUser(userId),
    adapter.getAnomalyFeedbackForUser(userId),
  ]);

  const budgets: Budget[] = budgetRows.map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    month: String(r.month),
    totalBudget: Number(r.total_budget || 0),
    categoryBudgets: r.category_budgets_json ? JSON.parse(String(r.category_budgets_json)) : [],
    rolloverEnabled: Boolean(r.rollover_enabled),
    alertThresholds: r.alert_thresholds_json
      ? JSON.parse(String(r.alert_thresholds_json))
      : { normal: 75, high: 90, exceeded: 100 },
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  }));

  const goals: SavingsGoal[] = goalRows.map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    title: String(r.title),
    targetAmount: Number(r.target_amount || 0),
    currentAmount: Number(r.current_amount || 0),
    targetDate: String(r.target_date || ''),
    estimatedCompletionDate: String(r.estimated_completion_date || r.target_date || ''),
    monthlyContribution: Number(r.monthly_contribution || 0),
    priority: (String(r.priority || 'MEDIUM') as SavingsGoal['priority']) || 'MEDIUM',
    category: r.category ? String(r.category) : undefined,
    linkedAccountId: r.linked_account_id ? String(r.linked_account_id) : undefined,
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  }));

  const bills: Bill[] = billRows.map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    accountId: r.account_id ? String(r.account_id) : undefined,
    name: String(r.name),
    merchant: String(r.merchant),
    amount: Number(r.amount || 0),
    category: String(r.category || 'Utilities') as TransactionCategory,
    dueDate: String(r.due_date),
    frequency: (String(r.frequency || 'MONTHLY') as BillFrequency) || 'MONTHLY',
    status: String(r.status || 'UPCOMING') as BillStatus,
    notes: r.notes ? String(r.notes) : undefined,
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  }));

  const subscriptions: Subscription[] = subRows.map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    accountId: r.account_id ? String(r.account_id) : undefined,
    name: String(r.name),
    merchant: String(r.merchant),
    category: String(r.category || 'Subscriptions') as TransactionCategory,
    amount: Number(r.amount || 0),
    frequency: (String(r.frequency || 'MONTHLY') as Subscription['frequency']) || 'MONTHLY',
    nextBillingDate: String(r.next_renewal_date || ''),
    nextRenewalDate: String(r.next_renewal_date || ''),
    monthlyCost: Number(r.amount || 0),
    annualCost: Number(r.amount || 0) * 12,
    status: (String(r.status || 'ACTIVE') as Subscription['status']) || 'ACTIVE',
    notes: r.notes ? String(r.notes) : undefined,
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  }));

  const currency = (profile?.preferredCurrency || 'INR').toUpperCase();
  const anomalies = detectExplainableAnomalies({
    userId,
    currency,
    transactions: txPage.transactions,
    feedback: anomalyFeedback,
  }).anomalies;

  return {
    userId,
    currency,
    accounts,
    transactions: txPage.transactions,
    budgets,
    goals,
    bills,
    subscriptions,
    loans,
    anomalies,
    categoryFeedback,
  };
}

// Deny-by-default authentication for all dashboard, analytics, AI, and reporting routes
dashboardAiController.get(
  '/api/ai/status',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const [consent, feedback] = await Promise.all([
        getEffectivePrivacyConsent(userId),
        getDatabaseAdapter().getCategoryFeedbackForUser(userId),
      ]);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        externalProviderConfigured: isServerGeminiKeyConfigured(),
        externalProviderName: 'Google Gemini (Server-Side Minimized Aggregates)',
        aiPersonalizationConsent: consent.aiPersonalization,
        dataSharingConsent: consent.dataSharing,
        learnedRulesCount: feedback.length,
        localDeterministicEngineAvailable: true,
      });
    } catch {
      return res.status(500).json({ error: 'Unable to load AI assistant status.' });
    }
  }
);

dashboardAiController.get(
  '/api/dashboard',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(
      String(res.locals.correlationId || 'dashboard'),
      'dashboard'
    );
    try {
      const userId = req.userId!;
      const result = await buildAuthoritativeDashboard(userId, {
        period: typeof req.query.period === 'string' ? req.query.period : undefined,
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
        accountId: typeof req.query.accountId === 'string' ? req.query.accountId : undefined,
      });
      if (!result.ok) {
        return res.status(result.status).json({
          error: result.error,
          code: result.code,
        });
      }
      return res.json(result.data);
    } catch (err: unknown) {
      reqLogger.error('Failed to compute authoritative financial dashboard', { err });
      return res
        .status(500)
        .json({ error: 'We could not load your financial dashboard. Please try again.' });
    }
  }
);

dashboardAiController.get('/api/insights', authenticate, (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const list = Array.from(db.insights.values()).filter((i) => i.userId === userId);
  return res.json({ insights: list });
});

dashboardAiController.get(
  '/api/anomalies',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const adapter = getDatabaseAdapter();
      const [profile, txPage, feedback] = await Promise.all([
        adapter.getProfileForUser(userId),
        adapter.queryTransactionsPaginated(userId, {
          page: 1,
          limit: 500,
          sortBy: 'date',
          sortOrder: 'desc',
        }),
        adapter.getAnomalyFeedbackForUser(userId),
      ]);
      const currency = (profile?.preferredCurrency || 'INR').toUpperCase();
      const result = detectExplainableAnomalies({
        userId,
        currency,
        transactions: txPage.transactions,
        feedback,
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        anomalies: result.anomalies,
        total: result.anomalies.length,
        refundAdjustedCount: result.refundAdjustedCount,
        evaluatedExpenseCount: result.evaluatedExpenseCount,
        currency,
      });
    } catch {
      return res.status(500).json({ error: 'Failed to evaluate transaction anomalies.' });
    }
  }
);

dashboardAiController.post(
  '/api/anomalies/:id/action',
  authenticate,
  validateBody(anomalyActionSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const anomalyId = String(req.params.id || '').trim();
      const { status, correctedCategory, notes } = req.body as {
        status: string;
        correctedCategory?: string;
        notes?: string;
      };
      const txId = anomalyId.startsWith('anom-') ? anomalyId.slice(5) : anomalyId;
      const adapter = getDatabaseAdapter();
      const existingTx = await adapter.getTransactionForUser(txId, userId);

      if (!existingTx) {
        return res.status(404).json({
          error: 'Transaction associated with this anomaly was not found for your account.',
          code: 'ANOMALY_TRANSACTION_NOT_FOUND',
        });
      }

      const decisionMap: Record<string, AnomalyFeedbackDecision> = {
        CONFIRMED_NORMAL: 'CONFIRMED_NORMAL',
        DISMISSED: 'DISMISSED',
        CONFIRMED_FRAUD: 'CONFIRMED_SUSPICIOUS',
        CONFIRMED_SUSPICIOUS: 'CONFIRMED_SUSPICIOUS',
        REPORTED: 'CONFIRMED_SUSPICIOUS',
        CORRECTED_CATEGORY: 'CORRECTED_CATEGORY',
        UNDER_REVIEW: 'CONFIRMED_NORMAL',
      };
      const decision: AnomalyFeedbackDecision = decisionMap[status] || 'CONFIRMED_NORMAL';
      const nowIso = new Date().toISOString();

      let updatedTransaction: Transaction | null = null;
      if (decision === 'CORRECTED_CATEGORY') {
        if (!correctedCategory || !VALID_CATEGORIES.has(correctedCategory as TransactionCategory)) {
          return res.status(400).json({
            error: 'Please provide a valid correctedCategory when correcting an anomaly.',
            code: 'INVALID_CATEGORY',
          });
        }
        const prevCategory = existingTx.category;
        existingTx.category = correctedCategory as TransactionCategory;
        existingTx.userCorrected = true;
        existingTx.updatedAt = nowIso;
        const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash({
          id: existingTx.id,
          userId,
          date: existingTx.date,
          amount: existingTx.amount,
          type: existingTx.type,
          category: existingTx.category,
          merchant: existingTx.merchant,
        });
        const { record: ledgerRecord } = await blockchainAdapter.appendRecordAtomic({
          eventType: 'TRANSACTION_CORRECTED',
          recordId: existingTx.id,
          sha256Hash: blockchainHash,
          userId,
          correctionReason: `Anomaly category correction (${prevCategory} -> ${existingTx.category})`,
        });
        existingTx.blockchainHash = blockchainHash;
        existingTx.blockNumber = ledgerRecord.blockNumber;
        await adapter.updateTransactionAtomic({ transaction: existingTx, ledgerRecord });
        db.transactions.set(existingTx.id, existingTx);
        updatedTransaction = existingTx;

        await adapter.saveCategoryFeedback({
          id: 'fb-' + crypto.randomBytes(6).toString('hex'),
          userId,
          description: existingTx.description,
          originalPrediction: prevCategory,
          userCategory: existingTx.category,
          timestamp: nowIso,
        });
      }

      const feedbackRecord = {
        id: 'afb-' + crypto.randomBytes(6).toString('hex'),
        userId,
        anomalyId,
        transactionId: existingTx.id,
        decision,
        notes: notes?.trim() || undefined,
        timestamp: nowIso,
      };
      await adapter.saveAnomalyFeedback(feedbackRecord);

      return res.json({
        success: true,
        feedbackId: feedbackRecord.id,
        transactionId: existingTx.id,
        feedback: feedbackRecord,
        transaction: updatedTransaction,
        updatedTransaction,
        status:
          decision === 'CONFIRMED_SUSPICIOUS'
            ? 'REPORTED'
            : decision === 'DISMISSED'
              ? 'DISMISSED'
              : 'CONFIRMED_NORMAL',
        message:
          decision === 'CORRECTED_CATEGORY' && updatedTransaction
            ? `Category updated to ${updatedTransaction.category}, personal rule saved, and anomaly review recorded.`
            : `Anomaly decision (${decision}) persisted to your account history.`,
      });
    } catch {
      return res.status(500).json({ error: 'Failed to persist anomaly review decision.' });
    }
  }
);

dashboardAiController.get('/api/forecast', authenticate, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.userId!;
    const rawHorizon = String(req.query.horizon || '30D').toUpperCase();
    const horizon = (VALID_HORIZONS.has(rawHorizon) ? rawHorizon : '30D') as '7D' | '30D' | '90D';
    const ctx = await loadAuthoritativeAssistantContext(userId);
    const liquidBalance = ctx.accounts
      .filter(
        (a) =>
          a.status !== 'CLOSED' && a.accountType !== 'CREDIT_CARD' && a.accountType !== 'LIABILITY'
      )
      .reduce((s, a) => s + a.currentBalance, 0);

    const forecast = buildValidatedSpendingForecast({
      userId,
      currency: ctx.currency,
      transactions: ctx.transactions,
      budgets: ctx.budgets,
      currentLiquidBalance: liquidBalance,
      horizon,
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.json(forecast);
  } catch {
    return res.status(500).json({ error: 'Failed to compute validated spending forecast.' });
  }
});

dashboardAiController.post(
  '/api/what-if/simulate',
  authenticate,
  validateBody(whatIfSimulateSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const consent = await getEffectivePrivacyConsent(userId);
      if (!consent.aiPersonalization) {
        return res.status(403).json({
          error:
            'AI personalization consent is currently withdrawn. Re-enable AI Personalization in Security & Privacy settings to run simulations.',
          code: 'CONSENT_WITHDRAWN',
        });
      }
      const { scenarioName, amount, category, isRecurring } = req.body as {
        scenarioName?: string;
        amount: number;
        category: string;
        isRecurring: boolean;
      };
      const ctx = await loadAuthoritativeAssistantContext(userId);
      const liquidBalance = ctx.accounts
        .filter(
          (a) =>
            a.status !== 'CLOSED' &&
            a.accountType !== 'CREDIT_CARD' &&
            a.accountType !== 'LIABILITY'
        )
        .reduce((s, a) => s + a.currentBalance, 0);

      const validTxs = ctx.transactions.filter((t) => !t.isReversed && t.type !== 'TRANSFER');
      const months = new Set(validTxs.map((t) => t.date.slice(0, 7)));
      const monthCount = Math.max(1, months.size);
      const monthlyIncome =
        validTxs.filter((t) => t.type === 'INCOME').reduce((s, t) => s + t.amount, 0) / monthCount;
      const monthlyExpenses =
        validTxs.filter((t) => t.type === 'EXPENSE').reduce((s, t) => s + t.amount, 0) / monthCount;

      const currentMonth = new Date().toISOString().slice(0, 7);
      const categorySpendMap = new Map<TransactionCategory, number>();
      for (const tx of validTxs) {
        if (tx.type === 'EXPENSE' && tx.date.startsWith(currentMonth)) {
          categorySpendMap.set(tx.category, (categorySpendMap.get(tx.category) || 0) + tx.amount);
        }
      }

      const result = runGroundedWhatIfSimulation({
        currency: ctx.currency,
        scenarioName,
        amount,
        category: (VALID_CATEGORIES.has(category as TransactionCategory)
          ? category
          : 'Other') as TransactionCategory,
        isRecurring,
        currentLiquidBalance: liquidBalance,
        monthlyIncome,
        monthlyExpenses,
        categorySpendMap,
        budgets: ctx.budgets,
        goals: ctx.goals,
      });

      return res.json(result);
    } catch {
      return res.status(500).json({ error: 'Failed to simulate what-if financial scenario.' });
    }
  }
);

dashboardAiController.get(
  '/api/ai/budget-recommendations',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const consent = await getEffectivePrivacyConsent(userId);
      if (!consent.aiPersonalization) {
        return res.status(403).json({
          error:
            'AI personalization consent is withdrawn. Re-enable AI Personalization in Security & Privacy settings to generate budget recommendations.',
          code: 'CONSENT_WITHDRAWN',
        });
      }
      const ctx = await loadAuthoritativeAssistantContext(userId);
      const validTxs = ctx.transactions.filter((t) => !t.isReversed && t.type !== 'TRANSFER');
      const months = Math.max(1, new Set(validTxs.map((t) => t.date.slice(0, 7))).size);
      const monthlyIncome =
        validTxs.filter((t) => t.type === 'INCOME').reduce((s, t) => s + t.amount, 0) / months;
      const monthlyExpenses =
        validTxs.filter((t) => t.type === 'EXPENSE').reduce((s, t) => s + t.amount, 0) / months;

      const { budgetRecommendations } = buildGroundedRecommendations({
        currency: ctx.currency,
        transactions: ctx.transactions,
        budgets: ctx.budgets,
        goals: ctx.goals,
        monthlyHeadroom: monthlyIncome - monthlyExpenses,
      });
      return res.json({ recommendations: budgetRecommendations });
    } catch {
      return res.status(500).json({ error: 'Failed to generate budget recommendations.' });
    }
  }
);

dashboardAiController.get(
  '/api/ai/goal-recommendations',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const consent = await getEffectivePrivacyConsent(userId);
      if (!consent.aiPersonalization) {
        return res.status(403).json({
          error:
            'AI personalization consent is withdrawn. Re-enable AI Personalization in Security & Privacy settings to generate goal recommendations.',
          code: 'CONSENT_WITHDRAWN',
        });
      }
      const ctx = await loadAuthoritativeAssistantContext(userId);
      const validTxs = ctx.transactions.filter((t) => !t.isReversed && t.type !== 'TRANSFER');
      const months = Math.max(1, new Set(validTxs.map((t) => t.date.slice(0, 7))).size);
      const monthlyIncome =
        validTxs.filter((t) => t.type === 'INCOME').reduce((s, t) => s + t.amount, 0) / months;
      const monthlyExpenses =
        validTxs.filter((t) => t.type === 'EXPENSE').reduce((s, t) => s + t.amount, 0) / months;

      const { goalRecommendations } = buildGroundedRecommendations({
        currency: ctx.currency,
        transactions: ctx.transactions,
        budgets: ctx.budgets,
        goals: ctx.goals,
        monthlyHeadroom: monthlyIncome - monthlyExpenses,
      });
      return res.json({ recommendations: goalRecommendations });
    } catch {
      return res.status(500).json({ error: 'Failed to generate goal recommendations.' });
    }
  }
);

dashboardAiController.get('/api/ai/test-suite', authenticate, (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const txs = db.getUserTransactions(userId);
  const budgets = Array.from(db.budgets.values()).filter((b) => b.userId === userId);
  const goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);
  const recurring = Array.from(db.recurring.values()).filter((r) => r.userId === userId);

  const testResults = runAiTestBenchSuite(txs, budgets, goals, recurring);
  return res.json({
    tests: testResults,
    summary: {
      total: testResults.length,
      passed: testResults.filter((t) => t.status === 'PASSED').length,
      failed: testResults.filter((t) => t.status === 'FAILED').length,
      executionTimestamp: new Date().toISOString(),
    },
  });
});

dashboardAiController.post(
  '/api/chat',
  authenticate,
  validateBody(chatMessageSchema),
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'chat'), 'ai');
    try {
      const userId = req.userId!;
      const consent = await getEffectivePrivacyConsent(userId);
      if (!consent.aiPersonalization) {
        return res.status(403).json({
          error:
            'AI Assistant access requires AI Personalization consent. You can re-enable it in Security & Privacy settings.',
          code: 'CONSENT_WITHDRAWN',
        });
      }

      const adapter = getDatabaseAdapter();
      const rateCheck = await adapter.checkRateLimit(`ai-chat:${userId}`, 30, 60000);
      if (!rateCheck.allowed) {
        return res.status(429).json({
          error: `AI assistant rate limit reached. Please wait ${rateCheck.retryAfterSeconds} seconds.`,
          code: 'RATE_LIMIT_EXCEEDED',
        });
      }

      const { message, useExternalAi = false } = req.body as {
        message: string;
        useExternalAi?: boolean;
      };

      const context = await loadAuthoritativeAssistantContext(userId);
      const result = await runGroundedFinancialAssistant({
        query: message,
        context,
        allowExternalAi: consent.aiPersonalization && consent.dataSharing,
        useExternalAiRequested: Boolean(useExternalAi),
      });

      if (result.proposedAction) {
        await adapter.saveAiActionProposal(result.proposedAction);
      }

      res.setHeader('Cache-Control', 'no-store');
      return res.json(result);
    } catch (err: unknown) {
      reqLogger.error('AI chat assistant error', { err });
      return res.status(500).json({ error: 'Assistant error. Please try again.' });
    }
  }
);

dashboardAiController.post(
  '/api/chat/confirm-action',
  authenticate,
  validateBody(chatConfirmActionSchema),
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'chat-act'), 'ai');
    try {
      const userId = req.userId!;
      const { proposalId, confirmed } = req.body as { proposalId: string; confirmed: boolean };
      const adapter = getDatabaseAdapter();
      const proposal = await adapter.getAiActionProposalForUser(proposalId, userId);

      if (!proposal) {
        return res.status(404).json({
          error: 'Action proposal not found for this account.',
          code: 'PROPOSAL_NOT_FOUND',
        });
      }

      if (proposal.status !== 'PENDING') {
        return res.status(409).json({
          error: `This proposal has already been ${proposal.status.toLowerCase()}.`,
          code: 'PROPOSAL_ALREADY_PROCESSED',
          status: proposal.status,
        });
      }

      const nowIso = new Date().toISOString();
      if (Date.now() > Date.parse(proposal.expiresAt)) {
        await adapter.updateAiActionProposalStatus(
          proposal.id,
          userId,
          'EXPIRED',
          undefined,
          nowIso
        );
        return res.status(410).json({
          error:
            'This confirmation proposal has expired. Ask the assistant again to create a new one.',
          code: 'PROPOSAL_EXPIRED',
        });
      }

      if (!confirmed) {
        await adapter.updateAiActionProposalStatus(
          proposal.id,
          userId,
          'CANCELLED',
          undefined,
          nowIso
        );
        return res.json({
          executed: false,
          status: 'CANCELLED',
          proposalId: proposal.id,
          message: 'Proposed action cancelled. No financial records were changed.',
        });
      }

      // Claim atomically before mutating ledger so concurrent duplicate clicks cannot execute twice
      const claimed = await adapter.updateAiActionProposalStatus(
        proposal.id,
        userId,
        'CONFIRMED',
        undefined,
        nowIso
      );
      if (!claimed) {
        return res.status(409).json({
          error: 'This proposal was already processed.',
          code: 'PROPOSAL_ALREADY_PROCESSED',
        });
      }

      if (proposal.actionType === 'CREATE_TRANSACTION') {
        const p = proposal.payload;
        const amount = roundMoney(Number(p.amount));
        const txType =
          String(p.type || 'EXPENSE').toUpperCase() === 'INCOME' ? 'INCOME' : 'EXPENSE';
        const category = VALID_CATEGORIES.has(String(p.category) as TransactionCategory)
          ? (String(p.category) as TransactionCategory)
          : 'Other';
        const description = String(p.description || 'Confirmed assistant entry').slice(0, 200);
        const merchant = String(p.merchant || description).slice(0, 120);
        const date = String(p.date || nowIso.slice(0, 10)).slice(0, 10);
        const accountId = p.accountId ? String(p.accountId) : undefined;
        const paymentMethod =
          (String(p.paymentMethod || 'Debit Card') as PaymentMethod) || 'Debit Card';

        const targetAccount = accountId ? await adapter.getAccountForUser(accountId, userId) : null;
        if (targetAccount && targetAccount.status === 'CLOSED') {
          return res.status(409).json({
            error: 'Target account is archived and cannot receive new transactions.',
            code: 'ACCOUNT_ARCHIVED',
          });
        }

        const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
        const canonicalData = {
          id: txId,
          userId,
          date,
          amount,
          type: txType,
          category,
          merchant,
        };
        const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
        const { record: onChainRecord } = await blockchainAdapter.appendRecordAtomic({
          eventType: 'TRANSACTION_RECORDED',
          recordId: txId,
          sha256Hash: blockchainHash,
          userId,
        });

        const newTx: Transaction = {
          id: txId,
          userId,
          accountId: targetAccount?.id,
          accountName: targetAccount?.name,
          source: 'MANUAL',
          date,
          description,
          cleanDescription: description,
          amount,
          type: txType,
          category,
          paymentMethod,
          merchant,
          notes: `Confirmed via AI Assistant proposal ${proposal.id}`,
          aiConfidence: 100,
          aiPredictedCategory: category,
          userCorrected: false,
          blockchainHash,
          blockNumber: onChainRecord.blockNumber,
          blockchainVerified: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        const atomicRes = await adapter.createTransactionAtomic({
          transaction: newTx,
          account: targetAccount || undefined,
          auditEvent: {
            id: 'aud-' + crypto.randomBytes(6).toString('hex'),
            userId,
            eventType: 'AI_CONFIRMED_TRANSACTION',
            description: `User confirmed assistant-proposed ${txType} of ${amount} (${description}).`,
            timestamp: nowIso,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: String(req.headers['user-agent'] || 'Web Client').slice(0, 120),
            blockchainTxId: blockchainHash,
          },
          ledgerRecord: onChainRecord,
        });

        await adapter.saveAiActionProposal({
          ...proposal,
          status: 'CONFIRMED',
          executedRecordId: txId,
          confirmedAt: nowIso,
        });

        if (targetAccount && atomicRes.updatedBalance !== undefined) {
          targetAccount.currentBalance = atomicRes.updatedBalance;
          targetAccount.availableBalance =
            atomicRes.updatedAvailableBalance ?? atomicRes.updatedBalance;
          db.accounts.set(targetAccount.id, targetAccount);
        }
        db.transactions.set(txId, newTx);

        return res.status(201).json({
          executed: true,
          status: 'CONFIRMED',
          proposalId: proposal.id,
          transaction: newTx,
          message: 'Confirmed transaction posted to your ledger and anchored on audit chain.',
        });
      }

      // UPDATE_TRANSACTION_CATEGORY
      const p = proposal.payload;
      const newCategory = VALID_CATEGORIES.has(String(p.newCategory) as TransactionCategory)
        ? (String(p.newCategory) as TransactionCategory)
        : 'Other';
      const desc = String(p.description || '').trim();
      const txId = p.transactionId ? String(p.transactionId) : null;

      let updatedTransaction: Transaction | null = null;
      if (txId) {
        const existingTx = await adapter.getTransactionForUser(txId, userId);
        if (existingTx) {
          existingTx.category = newCategory;
          existingTx.userCorrected = true;
          existingTx.updatedAt = nowIso;
          const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash({
            id: existingTx.id,
            userId,
            date: existingTx.date,
            amount: existingTx.amount,
            type: existingTx.type,
            category: existingTx.category,
            merchant: existingTx.merchant,
          });
          const { record: ledgerRecord } = await blockchainAdapter.appendRecordAtomic({
            eventType: 'TRANSACTION_CORRECTED',
            recordId: existingTx.id,
            sha256Hash: blockchainHash,
            userId,
            correctionReason: `Confirmed AI assistant category update -> ${newCategory}`,
          });
          existingTx.blockchainHash = blockchainHash;
          existingTx.blockNumber = ledgerRecord.blockNumber;
          await adapter.updateTransactionAtomic({
            transaction: existingTx,
            ledgerRecord,
          });
          db.transactions.set(existingTx.id, existingTx);
          updatedTransaction = existingTx;
        }
      }

      const fbRecord: CategoryFeedbackRecord = {
        id: 'fb-' + crypto.randomBytes(6).toString('hex'),
        userId,
        description: desc || updatedTransaction?.description || 'Personal rule',
        originalPrediction: p.previousCategory
          ? (String(p.previousCategory) as TransactionCategory)
          : undefined,
        userCategory: newCategory,
        timestamp: nowIso,
      };
      await adapter.saveCategoryFeedback(fbRecord);
      await adapter.saveAiActionProposal({
        ...proposal,
        status: 'CONFIRMED',
        executedRecordId: updatedTransaction?.id || fbRecord.id,
        confirmedAt: nowIso,
      });

      return res.json({
        executed: true,
        status: 'CONFIRMED',
        proposalId: proposal.id,
        transaction: updatedTransaction,
        feedbackRule: fbRecord,
        message: updatedTransaction
          ? `Category updated to ${newCategory} and personal rule saved.`
          : `Personal categorization rule saved (${fbRecord.description} → ${newCategory}).`,
      });
    } catch (err: unknown) {
      reqLogger.error('AI action confirmation failed', { err });
      return res.status(500).json({ error: 'Unable to execute confirmed assistant action.' });
    }
  }
);

dashboardAiController.post(
  '/api/receipt/scan',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'scan'), 'ai');
    try {
      const userId = req.userId!;
      const consent = await getEffectivePrivacyConsent(userId);
      if (!consent.ocrProcessing) {
        return res.status(403).json({
          error:
            'Receipt OCR processing is disabled in your privacy consent settings. Re-enable OCR consent to scan receipts.',
          code: 'CONSENT_WITHDRAWN',
        });
      }

      const adapter = getDatabaseAdapter();
      const rateCheck = await adapter.checkRateLimit(`receipt-scan:${userId}`, 15, 60000);
      if (!rateCheck.allowed) {
        return res.status(429).json({
          error: `Receipt scanning rate limit exceeded. Please wait ${rateCheck.retryAfterSeconds} seconds.`,
          code: 'RATE_LIMIT_EXCEEDED',
        });
      }

      const { imageBase64, text, mimeType } = req.body || {};
      if (!imageBase64 && !text) {
        return res
          .status(400)
          .json({ error: 'Please provide either a receipt image or OCR text to scan.' });
      }

      const scanResult = await parseReceiptData(
        { imageBase64, text, mimeType },
        { allowExternalAi: consent.aiPersonalization }
      );
      return res.json(scanResult);
    } catch (err: unknown) {
      reqLogger.error('Receipt scan error', { err });
      return res
        .status(500)
        .json({ error: 'We could not process this receipt. Please try manual entry.' });
    }
  }
);

dashboardAiController.post(
  '/api/voice/parse',
  authenticate,
  validateBody(voiceParseSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const consent = await getEffectivePrivacyConsent(userId);
      if (!consent.voiceProcessing) {
        return res.status(403).json({
          error:
            'Voice expense parsing is disabled in your privacy consent settings. Re-enable Voice Processing consent to parse transcripts.',
          code: 'CONSENT_WITHDRAWN',
        });
      }
      const { transcript } = req.body as { transcript: string };
      const voiceResult = await parseVoiceExpense(transcript.trim(), {
        allowExternalAi: consent.aiPersonalization,
      });
      return res.json(voiceResult);
    } catch {
      return res
        .status(500)
        .json({ error: 'We could not interpret the spoken expense. Please try again.' });
    }
  }
);

dashboardAiController.get(
  '/api/cashflow/forecast',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const ctx = await loadAuthoritativeAssistantContext(userId);
      const cashFlow = buildAuthoritativeCashFlowProjection({
        userId,
        currency: ctx.currency,
        accounts: ctx.accounts,
        transactions: ctx.transactions,
        bills: ctx.bills,
        subscriptions: ctx.subscriptions,
        loans: ctx.loans,
        horizonDays: 30,
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.json(cashFlow);
    } catch {
      return res.status(500).json({ error: 'Could not generate cash flow projection.' });
    }
  }
);

dashboardAiController.get(
  '/api/analytics/summary',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const ctx = await loadAuthoritativeAssistantContext(userId);
      const summary = buildAuthoritativeAnalyticsSummary({
        userId,
        currency: ctx.currency,
        accounts: ctx.accounts,
        transactions: ctx.transactions,
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.json(summary);
    } catch {
      return res.status(500).json({ error: 'Could not compute financial analytics summary.' });
    }
  }
);

dashboardAiController.get('/api/recurring', authenticate, (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const list = Array.from(db.recurring.values()).filter((r) => r.userId === userId);
  const txs = db.getUserTransactions(userId);
  const telemetry = detectRecurringTelemetry(txs, list);
  return res.json({
    subscriptions: list,
    flags: telemetry.flags,
    totalMonthlyBurn: telemetry.totalMonthlyBurn,
    totalAnnualBurn: telemetry.totalAnnualBurn,
  });
});

dashboardAiController.post(
  '/api/recurring',
  authenticate,
  validateBody(recurringCreateSchema),
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const { merchant, description, amount, frequency, category, nextDueDate } = req.body as {
      merchant: string;
      description?: string;
      amount: number;
      frequency: 'WEEKLY' | 'MONTHLY' | 'ANNUAL';
      category: TransactionCategory;
      nextDueDate?: string;
    };

    const recId = 'rec-' + crypto.randomBytes(6).toString('hex');
    const newRec = {
      id: recId,
      userId,
      merchant,
      description: description || `${merchant} Subscription`,
      amount: Number(amount),
      frequency,
      category,
      nextDueDate: nextDueDate || new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0],
      status: 'ACTIVE' as const,
    };

    db.recurring.set(recId, newRec);
    return res.status(201).json({ message: 'Recurring payment registered.', subscription: newRec });
  }
);

dashboardAiController.post(
  '/api/recurring/:id/action',
  authenticate,
  validateBody(recurringActionSchema),
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const recId = String(req.params.id);
    const { status } = req.body as { status: 'ACTIVE' | 'PAUSED' | 'CANCELLED' };

    const rec = db.recurring.get(recId);
    if (!rec || rec.userId !== userId) {
      return res.status(404).json({ error: 'Recurring payment not found.' });
    }

    rec.status = status;
    return res.json({ message: `Subscription status updated to ${status}`, subscription: rec });
  }
);

dashboardAiController.get(
  '/api/ai/model-metrics',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const adapter = getDatabaseAdapter();
      const [ctx, feedback] = await Promise.all([
        loadAuthoritativeAssistantContext(userId),
        adapter.getAnomalyFeedbackForUser(userId),
      ]);
      const liquidBalance = ctx.accounts
        .filter(
          (a) =>
            a.status !== 'CLOSED' &&
            a.accountType !== 'CREDIT_CARD' &&
            a.accountType !== 'LIABILITY'
        )
        .reduce((s, a) => s + a.currentBalance, 0);
      const report = computeHonestAnalyticsEvaluation({
        userId,
        currency: ctx.currency,
        transactions: ctx.transactions,
        feedback,
        budgets: ctx.budgets,
        currentLiquidBalance: liquidBalance,
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.json(report);
    } catch {
      return res.status(500).json({ error: 'Failed to compute model evaluation metrics.' });
    }
  }
);

dashboardAiController.get(
  '/api/ai/feedback/category',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const rules = await getDatabaseAdapter().getCategoryFeedbackForUser(userId);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ rules, total: rules.length });
    } catch {
      return res.status(500).json({ error: 'Failed to retrieve categorization feedback rules.' });
    }
  }
);

dashboardAiController.post(
  '/api/ai/feedback/category',
  authenticate,
  validateBody(aiCategoryFeedbackSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const { description, userCategory, originalPrediction } = req.body as {
        description: string;
        userCategory: string;
        originalPrediction?: string;
      };
      if (!VALID_CATEGORIES.has(userCategory as TransactionCategory)) {
        return res.status(400).json({
          error: `Unsupported category "${userCategory}".`,
          code: 'INVALID_CATEGORY',
        });
      }

      const record: CategoryFeedbackRecord = {
        id: 'fb-' + crypto.randomBytes(6).toString('hex'),
        userId,
        description: description.trim(),
        originalPrediction:
          originalPrediction && VALID_CATEGORIES.has(originalPrediction as TransactionCategory)
            ? (originalPrediction as TransactionCategory)
            : undefined,
        userCategory: userCategory as TransactionCategory,
        timestamp: new Date().toISOString(),
      };
      await getDatabaseAdapter().saveCategoryFeedback(record);

      return res.status(201).json({
        success: true,
        rule: record,
        message: 'Personal category feedback rule saved.',
      });
    } catch {
      return res.status(500).json({ error: 'Failed to save category feedback rule.' });
    }
  }
);

dashboardAiController.delete(
  '/api/ai/feedback/category/:id',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const id = String(req.params.id || '').trim();
      const deleted = await getDatabaseAdapter().deleteCategoryFeedbackForUser(id, userId);
      if (!deleted) {
        return res.status(404).json({ error: 'Categorization rule not found.' });
      }
      return res.json({ success: true, deletedId: id });
    } catch {
      return res.status(500).json({ error: 'Failed to delete categorization rule.' });
    }
  }
);

dashboardAiController.post(
  '/api/ai/feedback/anomaly',
  authenticate,
  validateBody(aiAnomalyFeedbackSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const { anomalyId, decision, notes } = req.body as {
        anomalyId: string;
        decision: string;
        notes?: string;
      };
      const txId = anomalyId.startsWith('anom-') ? anomalyId.slice(5) : anomalyId;
      const adapter = getDatabaseAdapter();
      const tx = await adapter.getTransactionForUser(txId, userId);
      if (!tx) {
        return res.status(404).json({ error: 'Anomaly transaction not found for this account.' });
      }
      const mapped: AnomalyFeedbackDecision =
        decision === 'CONFIRMED_SUSPICIOUS' ||
        decision === 'REPORTED' ||
        decision === 'CONFIRMED_FRAUD'
          ? 'CONFIRMED_SUSPICIOUS'
          : decision === 'DISMISSED'
            ? 'DISMISSED'
            : decision === 'CORRECTED_CATEGORY'
              ? 'CORRECTED_CATEGORY'
              : 'CONFIRMED_NORMAL';
      const record = {
        id: 'afb-' + crypto.randomBytes(6).toString('hex'),
        userId,
        anomalyId,
        transactionId: tx.id,
        decision: mapped,
        notes: notes?.trim() || undefined,
        timestamp: new Date().toISOString(),
      };
      await adapter.saveAnomalyFeedback(record);
      return res.status(201).json({
        success: true,
        feedback: record,
        message: 'Anomaly feedback persisted successfully.',
      });
    } catch {
      return res.status(500).json({ error: 'Failed to persist anomaly feedback.' });
    }
  }
);

dashboardAiController.get(
  '/api/reports/monthly',
  authenticate,
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const rawMonth = String(req.query.month || '2026-08').trim();
    if (!/^\d{4}-\d{2}$/.test(rawMonth)) {
      return res.status(400).json({ error: 'Invalid month parameter. Expected YYYY-MM format.' });
    }
    const month = rawMonth;
    const user = db.users.get(userId);
    const txs = db.getUserTransactions(userId).filter((t) => t.date.startsWith(month));
    const anomalies = detectAnomalies(txs, userId);

    const totalIncome = txs.filter((t) => t.type === 'INCOME').reduce((s, t) => s + t.amount, 0);
    const totalExpense = txs.filter((t) => t.type === 'EXPENSE').reduce((s, t) => s + t.amount, 0);
    const netSavings = totalIncome - totalExpense;

    const categoryTotals: Record<string, number> = {};
    for (const t of txs.filter((tx) => tx.type === 'EXPENSE')) {
      categoryTotals[t.category] = (categoryTotals[t.category] || 0) + t.amount;
    }

    const canonicalStatement = JSON.stringify({
      userId,
      month,
      totalIncome,
      totalExpense,
      netSavings,
      txCount: txs.length,
      categories: categoryTotals,
    });
    const attestationHash = crypto.createHash('sha256').update(canonicalStatement).digest('hex');

    return res.json({
      month,
      user: { id: user?.id, name: user?.name, email: user?.email },
      summary: {
        totalIncome,
        totalExpense,
        netSavings,
        savingsRate: totalIncome > 0 ? Math.round((netSavings / totalIncome) * 100) : 0,
        transactionCount: txs.length,
        anomalyCount: anomalies.length,
      },
      categoryBreakdown: Object.entries(categoryTotals).map(([category, amount]) => ({
        category,
        amount,
        percentage: totalExpense > 0 ? Math.round((amount / totalExpense) * 100) : 0,
      })),
      anomaliesSummary: anomalies.map((a) => ({
        description: a.transactionDescription,
        amount: a.transactionAmount,
        date: a.transactionDate,
        category: a.category,
        deviation: a.deviationMultiplier,
      })),
      cryptographicSeal: {
        sha256Attestation: attestationHash,
        ledgerChannel: 'fintech-audit-channel',
        mspId: 'FintechOrg1MSP',
        timestamp: new Date().toISOString(),
        blockHeight: 42,
      },
    });
  }
);
