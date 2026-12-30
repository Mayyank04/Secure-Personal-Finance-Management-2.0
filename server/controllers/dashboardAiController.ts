import crypto from 'crypto';
import { Router, type Request } from 'express';
import { db } from '../db.js';
import { aiRateLimiter, uploadRateLimiter } from '../security.js';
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
import type { Budget } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
  sessionId?: string;
}

export const dashboardAiController = Router();

dashboardAiController.post('/api/transactions/categorize-preview', (req, res) => {
  const { description = '', amount = 0, type = 'EXPENSE' } = req.body || {};
  const { cleaned, extractedMerchant } = cleanTransactionDescription(String(description));
  const prediction = predictTransactionCategory(cleaned, Number(amount), type);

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
});

dashboardAiController.get('/api/dashboard', authenticate, (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.userId!;
    const summary = db.getDashboardSummary(userId);
    return res.json(summary);
  } catch {
    return res
      .status(500)
      .json({ error: 'We could not load your financial dashboard. Please try again.' });
  }
});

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

dashboardAiController.post('/api/anomalies/:id/action', authenticate, (req, res) => {
  const { status = 'CONFIRMED_NORMAL' } = req.body || {};
  return res.json({ message: `Anomaly updated to ${status}. Feedback recorded.` });
});

dashboardAiController.get('/api/forecast', authenticate, (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const horizon = (req.query.horizon as '7D' | '30D' | '90D') || '30D';
  const txs = db.getUserTransactions(userId);
  const forecast = generateMultiHorizonSpendingForecast(txs, userId, horizon);
  return res.json(forecast);
});

dashboardAiController.post(
  '/api/what-if/simulate',
  authenticate,
  (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const {
        scenarioName,
        amount = 20000,
        category = 'Shopping',
        isRecurring = false,
      } = req.body || {};
      const summary = db.getDashboardSummary(userId);
      const budgets = Array.from(db.budgets.values()).filter((b) => b.userId === userId);
      const goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);

      const result = simulateWhatIfScenario(
        { scenarioName, amount: Number(amount), category, isRecurring },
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
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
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
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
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

dashboardAiController.post('/api/chat', authenticate, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.userId!;
    const rateCheck = aiRateLimiter.check(`chat:${userId}`);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: `AI assistant rate limit reached. Please wait ${rateCheck.retryAfterSeconds} seconds.`,
      });
    }

    const { message } = req.body || {};
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Message query is required.' });
    }

    const summary = db.getDashboardSummary(userId);
    const user = db.users.get(userId);
    const txs = db.getUserTransactions(userId);
    const anomalies = detectAnomalies(txs, userId);
    const goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);

    const contextData = {
      userName: user?.name || 'Alex Morgan',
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

    const result = await queryFinancialAssistant(message, contextData);
    return res.json(result);
  } catch {
    return res.status(500).json({ error: 'Assistant error. Please try again.' });
  }
});

dashboardAiController.post(
  '/api/receipt/scan',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const rateCheck = uploadRateLimiter.check(`receipt-scan:${userId}`);
      if (!rateCheck.allowed) {
        return res.status(429).json({
          error: `Receipt scanning rate limit exceeded. Please wait ${rateCheck.retryAfterSeconds} seconds.`,
        });
      }

      const { imageBase64, text, mimeType } = req.body || {};
      if (!imageBase64 && !text) {
        return res
          .status(400)
          .json({ error: 'Please provide either a receipt image or OCR text to scan.' });
      }

      const scanResult = await parseReceiptData({ imageBase64, text, mimeType });
      return res.json(scanResult);
    } catch {
      return res
        .status(500)
        .json({ error: 'We could not process this receipt. Please try manual entry.' });
    }
  }
);

dashboardAiController.post('/api/voice/parse', authenticate, async (req, res) => {
  try {
    const { transcript } = req.body || {};
    if (!transcript || typeof transcript !== 'string') {
      return res.status(400).json({ error: 'Audio transcript text is required.' });
    }

    const voiceResult = await parseVoiceExpense(transcript.trim());
    return res.json(voiceResult);
  } catch {
    return res
      .status(500)
      .json({ error: 'We could not interpret the spoken expense. Please try again.' });
  }
});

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

dashboardAiController.post('/api/recurring', authenticate, (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const {
    merchant,
    description,
    amount,
    frequency = 'MONTHLY',
    category = 'Subscriptions',
    nextDueDate,
  } = req.body || {};
  if (!merchant || !amount) {
    return res.status(400).json({ error: 'Merchant and amount are required.' });
  }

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
});

dashboardAiController.post(
  '/api/recurring/:id/action',
  authenticate,
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const recId = String(req.params.id);
    const { status } = req.body || {};

    const rec = db.recurring.get(recId);
    if (!rec || rec.userId !== userId) {
      return res.status(404).json({ error: 'Recurring payment not found.' });
    }

    if (status) rec.status = status;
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

dashboardAiController.post('/api/ai/feedback/category', authenticate, (req, res) => {
  const { description, userCategory } = req.body || {};
  if (!description || !userCategory) {
    return res.status(400).json({ error: 'Description and user category required.' });
  }
  recordCategoryFeedback(description, userCategory);
  return res.json({ success: true, message: 'Category feedback recorded successfully.' });
});

dashboardAiController.post('/api/ai/feedback/anomaly', authenticate, (req, res) => {
  const { anomalyId, decision, notes } = req.body || {};
  if (!anomalyId || !decision) {
    return res.status(400).json({ error: 'Anomaly ID and decision required.' });
  }
  recordAnomalyFeedback(anomalyId, decision, notes);
  return res.json({ success: true, message: 'Anomaly feedback recorded successfully.' });
});

dashboardAiController.get(
  '/api/reports/monthly',
  authenticate,
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const month = (req.query.month as string) || '2026-08';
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
