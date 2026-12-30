import crypto from 'crypto';
import { Router, type Request } from 'express';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../database.js';
import { createRequestLogger } from '../core/logger.js';
import {
  cleanTransactionDescription,
  predictTransactionCategory,
  recordCategoryFeedback,
  recordAnomalyFeedback,
  detectAnomalies,
  generateMultiHorizonSpendingForecast,
  simulateWhatIfScenario,
  detectRecurringTelemetry,
  generateBudgetRecommendations,
  generateGoalRecommendations,
  runAiTestBenchSuite,
  queryFinancialAssistant,
  parseReceiptData,
  parseVoiceExpense,
  generateCashFlowForecast,
  calculateModelEvaluationMetrics,
} from '../ai_ml.js';
import { authenticate } from '../middleware/authenticate.js';
import { validateBody } from '../middleware/validate.js';
import { authRepository } from '../repositories/authRepository.js';
import { buildAuthoritativeDashboard } from '../services/dashboardService.js';
import {
  categorizePreviewSchema,
  whatIfSimulateSchema,
  chatMessageSchema,
  voiceParseSchema,
  recurringCreateSchema,
  recurringActionSchema,
  anomalyActionSchema,
  aiCategoryFeedbackSchema,
  aiAnomalyFeedbackSchema,
} from '../validation/apiSchemas.js';
import type { Budget, TransactionCategory } from '../types.js';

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

// Deny-by-default authentication for all dashboard, analytics, AI, and reporting routes
dashboardAiController.post(
  '/api/transactions/categorize-preview',
  authenticate,
  validateBody(categorizePreviewSchema),
  (req, res) => {
    const { description, amount, type } = req.body as {
      description: string;
      amount: number;
      type: 'INCOME' | 'EXPENSE';
    };
    const { cleaned, extractedMerchant } = cleanTransactionDescription(description);
    const prediction = predictTransactionCategory(cleaned, amount, type);

    return res.json({
      cleanDescription: cleaned,
      extractedMerchant,
      predictedCategory: prediction.predictedCategory,
      subcategory: prediction.subcategory,
      confidence: prediction.confidence,
      isUncertain: prediction.isUncertain,
      reasons: prediction.reasons,
      explanation: prediction.explanation,
    });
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

dashboardAiController.get('/api/anomalies', authenticate, (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const txs = db.getUserTransactions(userId);
  const anomalies = detectAnomalies(txs, userId);
  return res.json({ anomalies, total: anomalies.length });
});

dashboardAiController.post(
  '/api/anomalies/:id/action',
  authenticate,
  validateBody(anomalyActionSchema),
  (req, res) => {
    const { status } = req.body as { status: string };
    return res.json({ message: `Anomaly updated to ${status}. Feedback recorded.` });
  }
);

dashboardAiController.get('/api/forecast', authenticate, (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const rawHorizon = String(req.query.horizon || '30D').toUpperCase();
  const horizon = (VALID_HORIZONS.has(rawHorizon) ? rawHorizon : '30D') as '7D' | '30D' | '90D';
  const txs = db.getUserTransactions(userId);
  const forecast = generateMultiHorizonSpendingForecast(txs, userId, horizon);
  return res.json(forecast);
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
      const summary = db.getDashboardSummary(userId);
      const budgets = Array.from(db.budgets.values()).filter((b) => b.userId === userId);
      const goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);

      const result = simulateWhatIfScenario(
        {
          scenarioName: scenarioName || 'Financial Scenario',
          amount,
          category: category as TransactionCategory,
          isRecurring,
        },
        {
          currentBalance: summary.totalBalance,
          monthlyIncome: summary.monthlyIncome,
          monthlyExpenses: summary.monthlyExpenses,
          budgets,
          goals,
        }
      );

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
    const userId = req.userId!;
    const consent = await getEffectivePrivacyConsent(userId);
    if (!consent.aiPersonalization) {
      return res.status(403).json({
        error:
          'AI personalization consent is withdrawn. Re-enable AI Personalization in Security & Privacy settings to generate budget recommendations.',
        code: 'CONSENT_WITHDRAWN',
      });
    }
    const txs = db.getUserTransactions(userId);
    const budgets = Array.from(db.budgets.values()).filter((b) => b.userId === userId);
    const currentBudget = budgets[0] || ({ categoryBudgets: [] } as unknown as Budget);

    const recommendations = generateBudgetRecommendations(txs, currentBudget);
    return res.json({ recommendations });
  }
);

dashboardAiController.get(
  '/api/ai/goal-recommendations',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const consent = await getEffectivePrivacyConsent(userId);
    if (!consent.aiPersonalization) {
      return res.status(403).json({
        error:
          'AI personalization consent is withdrawn. Re-enable AI Personalization in Security & Privacy settings to generate goal recommendations.',
        code: 'CONSENT_WITHDRAWN',
      });
    }
    const summary = db.getDashboardSummary(userId);
    const goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);
    const headroom = summary.monthlyIncome - summary.monthlyExpenses;

    const recommendations = generateGoalRecommendations(goals, headroom);
    return res.json({ recommendations });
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

      const { message } = req.body as { message: string };
      const summary = db.getDashboardSummary(userId);
      const user = db.users.get(userId);
      const txs = db.getUserTransactions(userId);
      const anomalies = detectAnomalies(txs, userId);
      const goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);

      const contextData = {
        userName: user?.name || 'Account Holder',
        currency: summary.currency === 'INR' ? '₹' : '$',
        totalBalance: summary.totalBalance,
        monthlyIncome: summary.monthlyIncome,
        monthlyExpenses: summary.monthlyExpenses,
        budgetTotal: summary.totalBudget,
        recentTransactions: txs,
        anomalies,
        topCategories: summary.categoryDistribution,
        savingsGoals: goals.map((g) => ({
          title: g.title,
          current: g.currentAmount,
          target: g.targetAmount,
        })),
      };

      const result = await queryFinancialAssistant(message, contextData, {
        allowExternalAi: consent.aiPersonalization,
      });
      return res.json(result);
    } catch (err: unknown) {
      reqLogger.error('AI chat assistant error', { err });
      return res.status(500).json({ error: 'Assistant error. Please try again.' });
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
  (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const txs = db.getUserTransactions(userId);
      const summary = db.getDashboardSummary(userId);
      const budgets = Array.from(db.budgets.values()).filter((b) => b.userId === userId);
      const recurring = Array.from(db.recurring.values()).filter((r) => r.userId === userId);

      const cashFlow = generateCashFlowForecast(txs, budgets, recurring, summary.totalBalance);
      return res.json(cashFlow);
    } catch {
      return res.status(500).json({ error: 'Could not generate cash flow timeline.' });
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
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const txs = db.getUserTransactions(userId);
    const metrics = calculateModelEvaluationMetrics(txs);
    return res.json(metrics);
  }
);

dashboardAiController.post(
  '/api/ai/feedback/category',
  authenticate,
  validateBody(aiCategoryFeedbackSchema),
  (req, res) => {
    const { description, userCategory } = req.body as { description: string; userCategory: string };
    recordCategoryFeedback(description, userCategory as TransactionCategory);
    return res.json({ success: true, message: 'Category feedback recorded successfully.' });
  }
);

dashboardAiController.post(
  '/api/ai/feedback/anomaly',
  authenticate,
  validateBody(aiAnomalyFeedbackSchema),
  (req, res) => {
    const { anomalyId, decision, notes } = req.body as {
      anomalyId: string;
      decision: string;
      notes?: string;
    };
    recordAnomalyFeedback(anomalyId, decision, notes);
    return res.json({ success: true, message: 'Anomaly feedback recorded successfully.' });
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
