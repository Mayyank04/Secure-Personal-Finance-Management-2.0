import crypto from 'crypto';
import type { IDatabaseAdapter } from '../db/types.js';
import type {
  NotificationDeliveryCapabilities,
  NotificationItem,
  NotificationPreferences,
  NotificationType,
} from '../types.js';
import { getEmailDeliveryStatus } from './emailService.js';
import { computeBudgetsWithRollover } from './budgetService.js';
import { detectExplainableAnomalies } from './financialIntelligenceService.js';
import { formatCurrencyAmount } from '../currencyService.js';

export function getDefaultNotificationPreferences(userId: string): NotificationPreferences {
  return {
    userId,
    inAppEnabled: true,
    budgetAlerts: true,
    billReminders: true,
    anomalyAlerts: true,
    subscriptionRenewals: true,
    securityAlerts: true,
    goalMilestones: true,
    emailEnabled: false,
    pushEnabled: false,
    updatedAt: new Date().toISOString(),
  };
}

export function getNotificationDeliveryCapabilities(): NotificationDeliveryCapabilities {
  const email = getEmailDeliveryStatus();
  return {
    inApp: {
      available: true,
      provider: 'Persistent Database Inbox',
    },
    email: {
      available: email.liveDeliveryConfigured,
      provider: email.provider,
      status: email.status,
      note: email.liveDeliveryConfigured
        ? `Live email provider (${email.provider}) is configured.`
        : 'External email notifications are not delivered in this environment until an approved SMTP/Resend provider is configured.',
    },
    push: {
      available: false,
      provider: 'None configured',
      status: 'not_configured',
      note: 'Browser/mobile push notifications require Web Push VAPID keys not configured in this deployment.',
    },
  };
}

export function isNotificationAllowedByPreferences(
  type: NotificationType,
  prefs: NotificationPreferences
): boolean {
  // Critical security alerts are always recorded in-app regardless of general mute settings
  if (type === 'SECURITY_ALERT') return true;
  if (!prefs.inAppEnabled) return false;

  switch (type) {
    case 'BUDGET_WARNING':
    case 'BUDGET_EXCEEDED':
      return prefs.budgetAlerts;
    case 'BILL_REMINDER':
      return prefs.billReminders;
    case 'ANOMALY_ALERT':
    case 'UNUSUAL_SPENDING':
      return prefs.anomalyAlerts;
    case 'SUBSCRIPTION_RENEWAL':
    case 'RECURRING_PAYMENT':
      return prefs.subscriptionRenewals;
    case 'GOAL_PROGRESS':
      return prefs.goalMilestones;
    default:
      return true;
  }
}

export async function getOrCreateNotificationPreferences(
  adapter: IDatabaseAdapter,
  userId: string
): Promise<NotificationPreferences> {
  const existing = await adapter.getNotificationPreferencesForUser(userId);
  if (existing) return existing;
  return getDefaultNotificationPreferences(userId);
}

export async function createDurableNotification(
  adapter: IDatabaseAdapter,
  input: {
    userId: string;
    type: NotificationType;
    title: string;
    message: string;
    severity?: 'INFO' | 'WARNING' | 'ALERT' | 'SUCCESS';
    relatedRecordId?: string;
    actionUrl?: string;
    dedupeKey?: string;
  }
): Promise<{
  created: boolean;
  deduplicated: boolean;
  suppressedByPreference: boolean;
  notification: NotificationItem | null;
  delivery: {
    inAppDelivered: boolean;
    emailDelivered: false;
    pushDelivered: false;
    capabilities: NotificationDeliveryCapabilities;
  };
}> {
  const capabilities = getNotificationDeliveryCapabilities();
  const prefs = await getOrCreateNotificationPreferences(adapter, input.userId);
  const allowed = isNotificationAllowedByPreferences(input.type, prefs);

  if (!allowed) {
    return {
      created: false,
      deduplicated: false,
      suppressedByPreference: true,
      notification: null,
      delivery: {
        inAppDelivered: false,
        emailDelivered: false,
        pushDelivered: false,
        capabilities,
      },
    };
  }

  const notif: NotificationItem = {
    id: 'notif-' + crypto.randomBytes(6).toString('hex'),
    userId: input.userId,
    type: input.type,
    title: input.title.trim().slice(0, 240),
    message: input.message.trim().slice(0, 1000),
    severity: input.severity || 'INFO',
    relatedRecordId: input.relatedRecordId,
    actionUrl: input.actionUrl,
    dedupeKey: input.dedupeKey ? input.dedupeKey.trim().slice(0, 128) : undefined,
    deliveryChannel: 'IN_APP',
    deliveryStatus: 'DELIVERED',
    isRead: false,
    timestamp: new Date().toISOString(),
  };

  const res = await adapter.saveNotificationIdempotent(notif);
  return {
    created: res.created,
    deduplicated: res.deduplicated,
    suppressedByPreference: false,
    notification: res.notification,
    delivery: {
      inAppDelivered: true,
      emailDelivered: false,
      pushDelivered: false,
      capabilities,
    },
  };
}

/**
 * Idempotently inspects authoritative ledger records (overdue bills, exceeded budgets, pending anomalies)
 * and persists deduplicated in-app notifications. Safe to retry unlimited times without duplicate alerts.
 */
export async function syncLedgerAlertNotifications(
  adapter: IDatabaseAdapter,
  userId: string
): Promise<{
  createdCount: number;
  deduplicatedCount: number;
  suppressedCount: number;
  notifications: NotificationItem[];
}> {
  const isPg = adapter.provider === 'postgresql';
  const p1 = isPg ? '$1' : '?';

  const [profile, accounts, txPage, budgetRows, billRows, anomalyFeedback] = await Promise.all([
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
      `SELECT * FROM bills WHERE user_id = ${p1} ORDER BY due_date ASC;`,
      [userId]
    ),
    adapter.getAnomalyFeedbackForUser(userId),
  ]);

  const currency = (profile?.preferredCurrency || 'INR').toUpperCase();
  const fmt = (n: number) => formatCurrencyAmount(n, currency);
  const todayIso = new Date().toISOString().slice(0, 10);

  let createdCount = 0;
  let deduplicatedCount = 0;
  let suppressedCount = 0;
  const createdOrExisting: NotificationItem[] = [];

  // 1. Overdue or due-soon unpaid bills
  for (const r of billRows) {
    const status = String(r.status || 'UPCOMING');
    if (status === 'PAID' || status === 'CANCELLED') continue;
    const dueDate = String(r.due_date || '');
    const id = String(r.id);
    const name = String(r.name || 'Scheduled Bill');
    const amount = Number(r.amount || 0);

    if (dueDate && dueDate < todayIso) {
      const outcome = await createDurableNotification(adapter, {
        userId,
        type: 'BILL_REMINDER',
        title: `Overdue Bill: ${name}`,
        message: `${name} (${fmt(amount)}) was due on ${dueDate} and remains unpaid.`,
        severity: 'ALERT',
        relatedRecordId: id,
        actionUrl: 'bills',
        dedupeKey: `bill-overdue:${id}:${dueDate}`,
      });
      if (outcome.created) createdCount += 1;
      else if (outcome.deduplicated) deduplicatedCount += 1;
      else if (outcome.suppressedByPreference) suppressedCount += 1;
      if (outcome.notification) createdOrExisting.push(outcome.notification);
    }
  }

  // 2. Exceeded or high-utilization budgets
  const budgets = budgetRows.map((r) => ({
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

  const enrichedBudgets = computeBudgetsWithRollover({
    budgets,
    transactions: txPage.transactions,
    accounts,
    preferredCurrency: currency,
  });

  for (const b of enrichedBudgets) {
    if (b.status === 'EXCEEDED') {
      const outcome = await createDurableNotification(adapter, {
        userId,
        type: 'BUDGET_EXCEEDED',
        title: `Budget Exceeded (${b.month})`,
        message: `Spending of ${fmt(b.spentAmount)} exceeded your effective ${b.month} budget (${fmt(b.effectiveBudget)}) by ${fmt(b.overspendAmount)}.`,
        severity: 'ALERT',
        relatedRecordId: b.id,
        actionUrl: 'budgets',
        dedupeKey: `budget-exceeded:${b.id}:${b.month}`,
      });
      if (outcome.created) createdCount += 1;
      else if (outcome.deduplicated) deduplicatedCount += 1;
      else if (outcome.suppressedByPreference) suppressedCount += 1;
      if (outcome.notification) createdOrExisting.push(outcome.notification);
    }
  }

  // 3. Pending LOO spending anomalies
  const anomRes = detectExplainableAnomalies({
    userId,
    currency,
    transactions: txPage.transactions,
    feedback: anomalyFeedback,
  });
  for (const anom of anomRes.anomalies.filter((a) => a.status === 'PENDING_REVIEW').slice(0, 5)) {
    const outcome = await createDurableNotification(adapter, {
      userId,
      type: 'ANOMALY_ALERT',
      title: `Unusual Expense Flagged: ${anom.transactionDescription}`,
      message: `${fmt(anom.transactionAmount)} on ${anom.transactionDate} is ${anom.deviationMultiplier}x your leave-one-out ${anom.category} baseline.`,
      severity: 'WARNING',
      relatedRecordId: anom.transactionId,
      actionUrl: 'insights',
      dedupeKey: `anomaly-pending:${anom.transactionId}`,
    });
    if (outcome.created) createdCount += 1;
    else if (outcome.deduplicated) deduplicatedCount += 1;
    else if (outcome.suppressedByPreference) suppressedCount += 1;
    if (outcome.notification) createdOrExisting.push(outcome.notification);
  }

  return {
    createdCount,
    deduplicatedCount,
    suppressedCount,
    notifications: createdOrExisting,
  };
}
