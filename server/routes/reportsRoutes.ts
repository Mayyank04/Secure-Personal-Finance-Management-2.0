import { Router, type Request, type Response } from 'express';
import { getDatabaseAdapter } from '../db/index.js';
import { authenticate, extractSessionToken } from '../middleware/authenticate.js';
import { authRepository } from '../repositories/authRepository.js';
import { blockchainAdapter } from '../blockchain.js';
import {
  buildAnnualReport,
  buildBudgetPerformanceReport,
  buildMonthlyReport,
  buildNetWorthReport,
  buildSpendingSummaryReport,
  serializeReportToSafeCsv,
  type ReportType,
} from '../services/reportsService.js';
import {
  createExpiringDownloadToken,
  verifyExpiringDownloadToken,
} from '../services/privateFileService.js';
import type { Budget } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
  sessionId?: string;
}

const VALID_REPORT_TYPES = new Set<ReportType>([
  'monthly',
  'annual',
  'spending',
  'net-worth',
  'budget',
]);

function setSensitiveHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

async function resolveExportUserId(req: AuthenticatedRequest): Promise<string | null> {
  // 1. Check short-lived signed export ticket first (for direct browser downloads)
  const rawTicket = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';
  const reportType = String(req.query.type || 'monthly').trim() as ReportType;
  if (rawTicket) {
    const verified = verifyExpiringDownloadToken(rawTicket, `report:${reportType}`, 'REPORT_EXPORT');
    if (!verified.valid) return null;
    return verified.userId;
  }

  // 2. Otherwise require valid authenticated session (cookie or bearer)
  const token = extractSessionToken(req);
  if (!token) return null;
  const session = await authRepository.findSessionByToken(token);
  if (!session || session.revokedAt || (session.expiresAt && session.expiresAt <= Date.now())) {
    return null;
  }
  return session.userId;
}

async function loadAuthoritativeReportInputs(
  userId: string,
  opts?: {
    startDate?: string;
    endDate?: string;
    accountId?: string | null;
    includeBudgets?: boolean;
    includeLoans?: boolean;
    includeAnomalyFeedback?: boolean;
    includeTransactions?: boolean;
  }
) {
  const adapter = getDatabaseAdapter();
  const isPg = adapter.provider === 'postgresql';
  const p1 = isPg ? '$1' : '?';

  const needTx = opts?.includeTransactions !== false;
  const needBudgets = opts?.includeBudgets === true;
  const needLoans = opts?.includeLoans === true;
  const needFeedback = opts?.includeAnomalyFeedback === true;

  const [user, profile, accounts, txPage, budgetRows, loans, anomalyFeedback, blockCountRows] =
    await Promise.all([
      authRepository.findUserById(userId),
      adapter.getProfileForUser(userId),
      adapter.getAccountsForUser(userId),
      needTx
        ? adapter.queryTransactionsPaginated(userId, {
            page: 1,
            limit: 5000,
            sortBy: 'date',
            sortOrder: 'desc',
            startDate: opts?.startDate,
            endDate: opts?.endDate,
            accountId: opts?.accountId || undefined,
          })
        : Promise.resolve({ transactions: [], total: 0 }),
      needBudgets
        ? adapter.query<Record<string, unknown>>(
            `SELECT * FROM budgets WHERE user_id = ${p1} ORDER BY month DESC;`,
            [userId]
          )
        : Promise.resolve([]),
      needLoans ? adapter.getLoansForUser(userId) : Promise.resolve([]),
      needFeedback ? adapter.getAnomalyFeedbackForUser(userId) : Promise.resolve([]),
      adapter
        .query<{ cnt: string | number }>(`SELECT COUNT(*) AS cnt FROM blockchain_blocks;`)
        .catch(() => []),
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

  const dbBlockCount = Number(blockCountRows[0]?.cnt || 0);
  const blockHeight =
    dbBlockCount > 0 ? dbBlockCount : blockchainAdapter.getLedgerStatus().blockHeight;

  return {
    user: {
      id: user?.id || userId,
      name: user?.name || 'Account Holder',
      email: user?.email || '',
    },
    currency: (profile?.preferredCurrency || 'INR').toUpperCase(),
    accounts,
    transactions: txPage.transactions,
    budgets,
    loans,
    anomalyFeedback,
    blockHeight,
  };
}

export const reportsRouter = Router();

reportsRouter.get('/monthly', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const rawMonth = String(req.query.month || new Date().toISOString().slice(0, 7)).trim();
    if (!/^\d{4}-\d{2}$/.test(rawMonth)) {
      return res.status(400).json({ error: 'Invalid month parameter. Expected YYYY-MM format.' });
    }
    const accountId =
      typeof req.query.accountId === 'string' && req.query.accountId.trim()
        ? req.query.accountId.trim()
        : null;
    const category =
      typeof req.query.category === 'string' && req.query.category.trim()
        ? req.query.category.trim()
        : null;

    const inputs = await loadAuthoritativeReportInputs(userId, {
      includeAnomalyFeedback: true,
      accountId,
    });
    const report = buildMonthlyReport({
      user: inputs.user,
      currency: inputs.currency,
      month: rawMonth,
      accountId,
      category,
      accounts: inputs.accounts,
      transactions: inputs.transactions,
      anomalyFeedback: inputs.anomalyFeedback,
      blockHeight: inputs.blockHeight,
    });
    setSensitiveHeaders(res);
    return res.json(report);
  } catch {
    return res.status(500).json({ error: 'Failed to generate monthly financial report.' });
  }
});

reportsRouter.get('/annual', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const rawYear = String(req.query.year || new Date().toISOString().slice(0, 4)).trim();
    if (!/^\d{4}$/.test(rawYear)) {
      return res.status(400).json({ error: 'Invalid year parameter. Expected YYYY format.' });
    }
    const accountId =
      typeof req.query.accountId === 'string' && req.query.accountId.trim()
        ? req.query.accountId.trim()
        : null;

    const inputs = await loadAuthoritativeReportInputs(userId, {
      startDate: `${rawYear}-01-01`,
      endDate: `${rawYear}-12-31`,
      accountId,
    });
    const report = buildAnnualReport({
      user: inputs.user,
      currency: inputs.currency,
      year: rawYear,
      accountId,
      accounts: inputs.accounts,
      transactions: inputs.transactions,
      blockHeight: inputs.blockHeight,
    });
    setSensitiveHeaders(res);
    return res.json(report);
  } catch {
    return res.status(500).json({ error: 'Failed to generate annual financial report.' });
  }
});

reportsRouter.get('/spending', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const today = new Date().toISOString().slice(0, 10);
    const defaultStart = `${today.slice(0, 7)}-01`;
    const startDate = String(req.query.startDate || defaultStart).trim();
    const endDate = String(req.query.endDate || today).trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return res
        .status(400)
        .json({ error: 'Invalid date range. Expected YYYY-MM-DD for startDate and endDate.' });
    }
    if (startDate > endDate) {
      return res.status(400).json({ error: 'startDate must be on or before endDate.' });
    }

    const accountId =
      typeof req.query.accountId === 'string' && req.query.accountId.trim()
        ? req.query.accountId.trim()
        : null;
    const category =
      typeof req.query.category === 'string' && req.query.category.trim()
        ? req.query.category.trim()
        : null;

    const inputs = await loadAuthoritativeReportInputs(userId, {
      startDate,
      endDate,
      accountId,
    });
    const report = buildSpendingSummaryReport({
      user: inputs.user,
      currency: inputs.currency,
      startDate,
      endDate,
      accountId,
      category,
      accounts: inputs.accounts,
      transactions: inputs.transactions,
      blockHeight: inputs.blockHeight,
    });
    setSensitiveHeaders(res);
    return res.json(report);
  } catch {
    return res.status(500).json({ error: 'Failed to generate spending summary report.' });
  }
});

reportsRouter.get('/net-worth', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const inputs = await loadAuthoritativeReportInputs(userId, {
      includeTransactions: false,
      includeLoans: true,
    });
    const report = buildNetWorthReport({
      user: inputs.user,
      currency: inputs.currency,
      accounts: inputs.accounts,
      loans: inputs.loans,
      blockHeight: inputs.blockHeight,
    });
    setSensitiveHeaders(res);
    return res.json(report);
  } catch {
    return res.status(500).json({ error: 'Failed to generate net worth balance sheet.' });
  }
});

reportsRouter.get('/budget', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const rawMonth = String(req.query.month || new Date().toISOString().slice(0, 7)).trim();
    if (!/^\d{4}-\d{2}$/.test(rawMonth)) {
      return res.status(400).json({ error: 'Invalid month parameter. Expected YYYY-MM format.' });
    }

    const inputs = await loadAuthoritativeReportInputs(userId, {
      includeBudgets: true,
    });
    const report = buildBudgetPerformanceReport({
      user: inputs.user,
      currency: inputs.currency,
      month: rawMonth,
      budgets: inputs.budgets,
      accounts: inputs.accounts,
      transactions: inputs.transactions,
      blockHeight: inputs.blockHeight,
    });
    setSensitiveHeaders(res);
    return res.json(report);
  } catch {
    return res.status(500).json({ error: 'Failed to generate budget performance report.' });
  }
});

reportsRouter.post(
  '/export-ticket',
  authenticate,
  (req: AuthenticatedRequest, res: Response) => {
    const userId = req.userId!;
    const reportType = String(req.body?.reportType || 'monthly').trim() as ReportType;
    if (!VALID_REPORT_TYPES.has(reportType)) {
      return res.status(400).json({ error: 'Invalid reportType for export ticket.' });
    }

    const issued = createExpiringDownloadToken({
      userId,
      resourceId: `report:${reportType}`,
      purpose: 'REPORT_EXPORT',
      ttlSeconds: 120,
    });

    setSensitiveHeaders(res);
    return res.status(201).json({
      ticket: issued.token,
      reportType,
      expiresAt: issued.expiresAt,
      expiresInSeconds: issued.expiresInSeconds,
    });
  }
);

reportsRouter.get('/export/csv', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const reportType = String(req.query.type || 'monthly').trim() as ReportType;
    if (!VALID_REPORT_TYPES.has(reportType)) {
      return res.status(400).json({ error: 'Unsupported report export type.' });
    }

    const userId = await resolveExportUserId(req);
    if (!userId) {
      return res.status(401).json({
        error: 'Valid authentication or signed export download ticket is required.',
        code: 'UNAUTHORIZED_EXPORT',
      });
    }

    // If caller passed both an active session AND a ticket belonging to another user, reject!
    const sessionToken = extractSessionToken(req);
    if (sessionToken && typeof req.query.ticket === 'string' && req.query.ticket.trim()) {
      const activeSession = await authRepository.findSessionByToken(sessionToken);
      if (
        activeSession &&
        !activeSession.revokedAt &&
        (!activeSession.expiresAt || activeSession.expiresAt > Date.now()) &&
        activeSession.userId !== userId
      ) {
        return res.status(403).json({
          error: 'Export ticket does not belong to the authenticated account.',
          code: 'FORBIDDEN_EXPORT',
        });
      }
    }

    const inputs = await loadAuthoritativeReportInputs(userId, {
      includeBudgets: reportType === 'budget',
      includeLoans: reportType === 'net-worth',
      includeAnomalyFeedback: reportType === 'monthly',
      includeTransactions: reportType !== 'net-worth',
    });
    const today = new Date().toISOString().slice(0, 10);
    const accountId =
      typeof req.query.accountId === 'string' && req.query.accountId.trim()
        ? req.query.accountId.trim()
        : null;
    const category =
      typeof req.query.category === 'string' && req.query.category.trim()
        ? req.query.category.trim()
        : null;

    let reportData;
    if (reportType === 'monthly') {
      const month = String(req.query.month || today.slice(0, 7)).trim();
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ error: 'Invalid month format.' });
      }
      reportData = buildMonthlyReport({
        user: inputs.user,
        currency: inputs.currency,
        month,
        accountId,
        category,
        accounts: inputs.accounts,
        transactions: inputs.transactions,
        anomalyFeedback: inputs.anomalyFeedback,
        blockHeight: inputs.blockHeight,
      });
    } else if (reportType === 'annual') {
      const year = String(req.query.year || today.slice(0, 4)).trim();
      if (!/^\d{4}$/.test(year)) {
        return res.status(400).json({ error: 'Invalid year format.' });
      }
      reportData = buildAnnualReport({
        user: inputs.user,
        currency: inputs.currency,
        year,
        accountId,
        accounts: inputs.accounts,
        transactions: inputs.transactions,
        blockHeight: inputs.blockHeight,
      });
    } else if (reportType === 'spending') {
      const startDate = String(req.query.startDate || `${today.slice(0, 7)}-01`).trim();
      const endDate = String(req.query.endDate || today).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        return res.status(400).json({ error: 'Invalid startDate/endDate format.' });
      }
      reportData = buildSpendingSummaryReport({
        user: inputs.user,
        currency: inputs.currency,
        startDate,
        endDate,
        accountId,
        category,
        accounts: inputs.accounts,
        transactions: inputs.transactions,
        blockHeight: inputs.blockHeight,
      });
    } else if (reportType === 'net-worth') {
      reportData = buildNetWorthReport({
        user: inputs.user,
        currency: inputs.currency,
        accounts: inputs.accounts,
        loans: inputs.loans,
        blockHeight: inputs.blockHeight,
      });
    } else {
      const month = String(req.query.month || today.slice(0, 7)).trim();
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ error: 'Invalid month format.' });
      }
      reportData = buildBudgetPerformanceReport({
        user: inputs.user,
        currency: inputs.currency,
        month,
        budgets: inputs.budgets,
        accounts: inputs.accounts,
        transactions: inputs.transactions,
        blockHeight: inputs.blockHeight,
      });
    }

    const { fileName, csv } = serializeReportToSafeCsv(reportData);
    setSensitiveHeaders(res);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.status(200).send(csv);
  } catch {
    return res.status(500).json({ error: 'Failed to export CSV report.' });
  }
});
