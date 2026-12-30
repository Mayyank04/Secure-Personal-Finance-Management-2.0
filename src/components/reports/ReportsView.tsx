import React, { useState, useEffect, useCallback } from 'react';
import {
  Bell,
  BellOff,
  Calendar,
  CheckCheck,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Landmark,
  Mail,
  PiggyBank,
  Printer,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import type {
  FinancialAccount,
  NotificationDeliveryCapabilities,
  NotificationItem,
  NotificationPreferences,
} from '../../types';
import { api } from '../../lib/api';
import { formatCurrency, formatDate } from '../../lib/utils';
import { useAuth } from '../../context/AuthContext';
import { MetricCardsGridSkeleton, TableSkeleton } from '../common/Skeleton';
import {
  Button,
  ChartContainer,
  EmptyState,
  ErrorState,
  FinancialCard,
  MetricStatCard,
  StatusBadge,
} from '../ui';

type ReportsTab = 'monthly' | 'annual' | 'spending' | 'net-worth' | 'budget' | 'notifications';

function formatCompactAxis(value: number, currency: string): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  return formatCurrency(value, currency);
}

export const ReportsView: React.FC = () => {
  const { currency, loadNotifications } = useAuth();
  const todayIso = new Date().toISOString().slice(0, 10);
  const currentMonth = todayIso.slice(0, 7);
  const currentYear = todayIso.slice(0, 4);

  const [activeTab, setActiveTab] = useState<ReportsTab>('monthly');
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonth);
  const [selectedYear, setSelectedYear] = useState<string>(currentYear);
  const [spendStart, setSpendStart] = useState<string>(`${currentMonth}-01`);
  const [spendEnd, setSpendEnd] = useState<string>(todayIso);
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);

  const [reportData, setReportData] = useState<any>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [isExportingCsv, setIsExportingCsv] = useState<boolean>(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState<boolean>(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Notifications Management State
  const [notifFilter, setNotifFilter] = useState<'all' | 'unread' | 'read'>('all');
  const [notificationsList, setNotificationsList] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [deliveryCaps, setDeliveryCaps] = useState<NotificationDeliveryCapabilities | null>(null);
  const [isSyncingAlerts, setIsSyncingAlerts] = useState<boolean>(false);
  const [isSavingPrefs, setIsSavingPrefs] = useState<boolean>(false);

  useEffect(() => {
    api
      .getAccounts(false)
      .then((res) => setAccounts(res.accounts || []))
      .catch(() => {});
  }, []);

  const loadNotificationsCenter = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const res = await api.getNotifications({ filter: notifFilter });
      setNotificationsList(res.notifications || []);
      setUnreadCount(res.unreadCount || 0);
      if (res.preferences) setPreferences(res.preferences);
      if (res.deliveryCapabilities) setDeliveryCaps(res.deliveryCapabilities);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    } finally {
      setIsLoading(false);
    }
  }, [notifFilter]);

  const loadActiveReport = useCallback(async () => {
    if (activeTab === 'notifications') {
      await loadNotificationsCenter();
      return;
    }

    try {
      setIsLoading(true);
      setError(null);
      let res: any;
      if (activeTab === 'monthly') {
        res = await api.getMonthlyReport(selectedMonth, {
          accountId: selectedAccountId || undefined,
        });
      } else if (activeTab === 'annual') {
        res = await api.getAnnualReport(selectedYear, selectedAccountId || undefined);
      } else if (activeTab === 'spending') {
        res = await api.getSpendingReport({
          startDate: spendStart,
          endDate: spendEnd,
          accountId: selectedAccountId || undefined,
        });
      } else if (activeTab === 'net-worth') {
        res = await api.getNetWorthReport();
      } else {
        res = await api.getBudgetReport(selectedMonth);
      }
      setReportData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to generate financial report.');
    } finally {
      setIsLoading(false);
    }
  }, [
    activeTab,
    selectedMonth,
    selectedYear,
    spendStart,
    spendEnd,
    selectedAccountId,
    loadNotificationsCenter,
  ]);

  useEffect(() => {
    loadActiveReport();
  }, [loadActiveReport, currency]);

  const handleExportCsv = async () => {
    if (activeTab === 'notifications') return;
    try {
      setIsExportingCsv(true);
      setActionNotice(null);
      const params: Record<string, string | undefined> | undefined =
        activeTab === 'monthly'
          ? { month: selectedMonth, accountId: selectedAccountId || undefined }
          : activeTab === 'annual'
            ? { year: selectedYear, accountId: selectedAccountId || undefined }
            : activeTab === 'spending'
              ? {
                  startDate: spendStart,
                  endDate: spendEnd,
                  accountId: selectedAccountId || undefined,
                }
              : activeTab === 'budget'
                ? { month: selectedMonth }
                : undefined;

      const { csv, fileName } = await api.downloadReportCsv(activeTab, params);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      setActionNotice(`Exported formula-safe CSV (${fileName}) via signed download ticket.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'CSV export failed.');
    } finally {
      setIsExportingCsv(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!reportData || activeTab === 'notifications') return;
    try {
      setIsGeneratingPdf(true);
      setActionNotice(null);
      const { generateProfessionalReportPdf } = await import('../../lib/pdfReportGenerator');
      const fileName = await generateProfessionalReportPdf(reportData);
      setActionNotice(`Compiled PDF statement (${fileName}) with charts and page numbering.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'PDF generation failed.');
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const handleSyncAlerts = async () => {
    try {
      setIsSyncingAlerts(true);
      setActionNotice(null);
      const res = await api.syncLedgerNotifications();
      await loadNotificationsCenter();
      await loadNotifications();
      setActionNotice(
        `Alert sync complete: ${res.createdCount} new, ${res.deduplicatedCount} deduplicated, ${res.suppressedCount} suppressed by preferences.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Alert sync failed.');
    } finally {
      setIsSyncingAlerts(false);
    }
  };

  const handleToggleRead = async (notif: NotificationItem) => {
    try {
      await api.markNotificationRead(notif.id, !notif.isRead);
      await loadNotificationsCenter();
      await loadNotifications();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update notification state.');
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await api.markAllNotificationsRead();
      await loadNotificationsCenter();
      await loadNotifications();
      setActionNotice('All notifications marked as read.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to mark all read.');
    }
  };

  const handleDeleteNotif = async (id: string) => {
    try {
      await api.deleteNotification(id);
      await loadNotificationsCenter();
      await loadNotifications();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete notification.');
    }
  };

  const handleTogglePreference = async (
    key: keyof Pick<
      NotificationPreferences,
      | 'inAppEnabled'
      | 'budgetAlerts'
      | 'billReminders'
      | 'anomalyAlerts'
      | 'subscriptionRenewals'
      | 'goalMilestones'
    >
  ) => {
    if (!preferences) return;
    try {
      setIsSavingPrefs(true);
      const nextVal = !preferences[key];
      const res = await api.updateNotificationPreferences({ [key]: nextVal });
      setPreferences(res.preferences);
      setActionNotice('Notification preference saved to your database.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save preference.');
    } finally {
      setIsSavingPrefs(false);
    }
  };

  const displayCurrency = reportData?.currency || currency;

  return (
    <div className="space-y-6 pb-24 lg:pb-12" data-testid="reports-view">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold text-[var(--cl-text)] tracking-tight">
              Financial Reports, Exports & Alerts
            </h1>
            <StatusBadge tone="positive">LEDGER-RECONCILED</StatusBadge>
          </div>
          <p className="text-xs text-[var(--cl-text-secondary)] mt-1">
            Authoritative monthly, annual, spending, net-worth, and budget statements with formula-safe CSV, vector PDF exports, and durable in-app alerts.
          </p>
        </div>

        {activeTab !== 'notifications' && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              variant="secondary"
              size="sm"
              isLoading={isExportingCsv}
              disabled={isLoading || !reportData}
              leftIcon={<FileSpreadsheet className="w-3.5 h-3.5" />}
              onClick={handleExportCsv}
              data-testid="export-csv-btn"
            >
              Export CSV
            </Button>
            <Button
              variant="primary"
              size="sm"
              isLoading={isGeneratingPdf}
              disabled={isLoading || !reportData}
              leftIcon={<Download className="w-3.5 h-3.5" />}
              onClick={handleDownloadPdf}
              data-testid="export-pdf-btn"
            >
              Download PDF
            </Button>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<Printer className="w-3.5 h-3.5" />}
              onClick={() => window.print()}
            >
              Print
            </Button>
          </div>
        )}
      </div>

      {/* Action Notice */}
      {actionNotice && (
        <div
          role="status"
          data-testid="reports-action-notice"
          className="px-4 py-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-[var(--cl-primary)] text-xs flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="font-medium">{actionNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="underline text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Report Categories"
        className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border)]"
      >
        {(
          [
            { id: 'monthly', label: 'Monthly', icon: Calendar },
            { id: 'annual', label: 'Annual', icon: TrendingUp },
            { id: 'spending', label: 'Spending', icon: FileText },
            { id: 'net-worth', label: 'Net Worth', icon: Landmark },
            { id: 'budget', label: 'Budgets', icon: PiggyBank },
            { id: 'notifications', label: 'Notifications & Prefs', icon: Bell, count: unreadCount },
          ] as Array<{
            id: ReportsTab;
            label: string;
            icon: React.ElementType;
            count?: number;
          }>
        ).map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-testid={`reports-tab-${tab.id}`}
              onClick={() => {
                setActionNotice(null);
                setActiveTab(tab.id);
              }}
              className={`px-3.5 py-2 rounded-[var(--cl-radius-md)] text-xs font-semibold transition-colors cursor-pointer flex items-center gap-2 ${
                isActive
                  ? 'bg-[var(--cl-primary)] text-[var(--cl-primary-fg)]'
                  : 'text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
              {tab.count !== undefined && tab.count > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-[var(--cl-radius-sm)] text-[10px] font-mono ${
                    isActive
                      ? 'bg-black/20 text-[var(--cl-primary-fg)]'
                      : 'bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)]'
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Filters Toolbar for Financial Reports */}
      {activeTab !== 'notifications' && activeTab !== 'net-worth' && (
        <FinancialCard padding="sm">
          <div className="flex flex-wrap items-end gap-3">
            {(activeTab === 'monthly' || activeTab === 'budget') && (
              <div className="space-y-1">
                <label
                  htmlFor="report-month"
                  className="block text-[11px] font-semibold text-[var(--cl-text-secondary)]"
                >
                  Accounting Month
                </label>
                <input
                  id="report-month"
                  type="month"
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="h-9 px-3 text-xs font-mono rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] text-[var(--cl-text)] border border-[var(--cl-border-strong)]"
                />
              </div>
            )}

            {activeTab === 'annual' && (
              <div className="space-y-1">
                <label
                  htmlFor="report-year"
                  className="block text-[11px] font-semibold text-[var(--cl-text-secondary)]"
                >
                  Fiscal Year
                </label>
                <select
                  id="report-year"
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(e.target.value)}
                  className="h-9 px-3 text-xs font-mono rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] text-[var(--cl-text)] border border-[var(--cl-border-strong)]"
                >
                  {[Number(currentYear), Number(currentYear) - 1, Number(currentYear) - 2].map(
                    (y) => (
                      <option key={y} value={String(y)}>
                        {y}
                      </option>
                    )
                  )}
                </select>
              </div>
            )}

            {activeTab === 'spending' && (
              <>
                <div className="space-y-1">
                  <label
                    htmlFor="spend-start"
                    className="block text-[11px] font-semibold text-[var(--cl-text-secondary)]"
                  >
                    Start Date
                  </label>
                  <input
                    id="spend-start"
                    type="date"
                    value={spendStart}
                    onChange={(e) => setSpendStart(e.target.value)}
                    className="h-9 px-3 text-xs font-mono rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] text-[var(--cl-text)] border border-[var(--cl-border-strong)]"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="spend-end"
                    className="block text-[11px] font-semibold text-[var(--cl-text-secondary)]"
                  >
                    End Date
                  </label>
                  <input
                    id="spend-end"
                    type="date"
                    value={spendEnd}
                    onChange={(e) => setSpendEnd(e.target.value)}
                    className="h-9 px-3 text-xs font-mono rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] text-[var(--cl-text)] border border-[var(--cl-border-strong)]"
                  />
                </div>
              </>
            )}

            {activeTab !== 'budget' && accounts.length > 0 && (
              <div className="space-y-1">
                <label
                  htmlFor="report-account"
                  className="block text-[11px] font-semibold text-[var(--cl-text-secondary)]"
                >
                  Account Scope
                </label>
                <select
                  id="report-account"
                  value={selectedAccountId}
                  onChange={(e) => setSelectedAccountId(e.target.value)}
                  className="h-9 px-3 text-xs rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] text-[var(--cl-text)] border border-[var(--cl-border-strong)]"
                >
                  <option value="">All Active Accounts</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <Button
              variant="secondary"
              size="sm"
              leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
              onClick={loadActiveReport}
            >
              Refresh
            </Button>
          </div>
        </FinancialCard>
      )}

      {error && (
        <ErrorState
          title="Could not load requested view"
          description={error}
          onRetry={loadActiveReport}
        />
      )}

      {isLoading ? (
        <div className="space-y-6">
          <MetricCardsGridSkeleton count={4} />
          <TableSkeleton rows={5} />
        </div>
      ) : (
        <>
          {/* MONTHLY REPORT */}
          {activeTab === 'monthly' && reportData?.reportType === 'monthly' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <MetricStatCard
                  label="Total Income"
                  amount={reportData.summary.totalIncome}
                  currency={displayCurrency}
                  accent="primary"
                  helperText={`${reportData.month} inflows`}
                />
                <MetricStatCard
                  label="Net Expenses"
                  amount={reportData.summary.totalExpense}
                  currency={displayCurrency}
                  accent="expense"
                  helperText={
                    reportData.summary.totalRefunds > 0
                      ? `Refunds netted: ${formatCurrency(reportData.summary.totalRefunds, displayCurrency)}`
                      : `${reportData.summary.transactionCount} reconciled records`
                  }
                />
                <MetricStatCard
                  label="Net Savings"
                  amount={reportData.summary.netSavings}
                  currency={displayCurrency}
                  accent={reportData.summary.netSavings >= 0 ? 'primary' : 'expense'}
                  helperText="Income minus net expenses"
                />
                <MetricStatCard
                  label="Measured Savings Rate"
                  formattedValue={
                    reportData.summary.savingsRate !== null
                      ? `${reportData.summary.savingsRate}%`
                      : 'Insufficient data'
                  }
                  accent="ai"
                  helperText={`${reportData.summary.anomalyCount} anomalies in period`}
                />
              </div>

              {reportData.hasMultipleCurrencies && (
                <FinancialCard
                  title="Multi-Currency Period Disclosure"
                  subtitle="Foreign-currency ledger entries are separated cleanly rather than summed into primary currency without exchange conversion."
                  padding="sm"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {reportData.currencyBreakdown.map((c: any) => (
                      <div
                        key={c.currency}
                        className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] font-mono text-xs space-y-1"
                      >
                        <div className="flex justify-between font-bold text-[var(--cl-text)]">
                          <span>{c.currency}</span>
                          <span>{c.transactionCount} tx</span>
                        </div>
                        <p className="text-[var(--cl-primary)]">
                          In: {formatCurrency(c.income, c.currency)}
                        </p>
                        <p className="text-[var(--cl-expense)]">
                          Out: {formatCurrency(c.expense, c.currency)}
                        </p>
                      </div>
                    ))}
                  </div>
                </FinancialCard>
              )}

              {reportData.summary.isEmpty ? (
                <FinancialCard>
                  <EmptyState
                    icon={<FileText className="w-6 h-6" />}
                    title={`No reconciled transactions in ${reportData.month}`}
                    description="Choose another accounting month or record income and expenses to populate this monthly financial statement."
                  />
                </FinancialCard>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <ChartContainer
                    title="Category Outflow Breakdown"
                    subtitle={`Net spending by category (${reportData.month})`}
                    isEmpty={reportData.categoryBreakdown.length === 0}
                  >
                    <div className="h-64 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={reportData.categoryBreakdown.slice(0, 8)}
                          margin={{ top: 10, right: 12, left: 4, bottom: 0 }}
                        >
                          <CartesianGrid
                            strokeDasharray="3 3"
                            stroke="var(--cl-border)"
                            vertical={false}
                          />
                          <XAxis
                            dataKey="category"
                            stroke="var(--cl-text-muted)"
                            fontSize={11}
                            tickLine={false}
                          />
                          <YAxis
                            stroke="var(--cl-text-muted)"
                            fontSize={11}
                            tickLine={false}
                            width={60}
                            tickFormatter={(v: number) => formatCompactAxis(v, displayCurrency)}
                          />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: 'var(--cl-surface)',
                              borderColor: 'var(--cl-border-strong)',
                              borderRadius: '10px',
                              fontSize: '12px',
                              color: 'var(--cl-text)',
                            }}
                            formatter={(val: unknown) => [
                              formatCurrency(Number(val), displayCurrency),
                              'Amount',
                            ]}
                          />
                          <Bar
                            dataKey="amount"
                            fill="var(--cl-primary)"
                            radius={[4, 4, 0, 0]}
                            maxBarSize={36}
                            isAnimationActive={false}
                          />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </ChartContainer>

                  <FinancialCard
                    title="Reconciled Category Ledger"
                    subtitle="Exact minor-unit category totals"
                    padding="none"
                  >
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] text-[11px] text-[var(--cl-text-muted)] uppercase">
                            <th className="py-2.5 px-4 text-left">Category</th>
                            <th className="py-2.5 px-4 text-right">Tx</th>
                            <th className="py-2.5 px-4 text-right">Amount</th>
                            <th className="py-2.5 px-4 text-right">Share</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--cl-border)] font-mono">
                          {reportData.categoryBreakdown.map((c: any) => (
                            <tr key={c.category}>
                              <td className="py-2.5 px-4 font-sans font-medium text-[var(--cl-text)]">
                                {c.category}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text-muted)]">
                                {c.transactionCount}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text)] font-semibold">
                                {formatCurrency(c.amount, displayCurrency)}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text-secondary)]">
                                {c.percentage}%
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </FinancialCard>
                </div>
              )}

              {/* Honest Local SHA-256 Attestation */}
              <FinancialCard padding="sm" className="bg-[var(--cl-bg-elevated)]">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-[var(--cl-text)]">
                    <ShieldCheck className="w-4 h-4 text-[var(--cl-primary)]" />
                    <span>Local Statement Attestation (SHA-256)</span>
                  </div>
                  <span className="font-mono text-[11px] text-[var(--cl-text-muted)]">
                    Local Chain Height: #{reportData.cryptographicSeal?.blockHeight}
                  </span>
                </div>
                <p className="font-mono text-[11px] text-[var(--cl-text-secondary)] break-all mt-1.5">
                  Digest: {reportData.cryptographicSeal?.sha256Attestation}
                </p>
              </FinancialCard>
            </div>
          )}

          {/* ANNUAL REPORT */}
          {activeTab === 'annual' && reportData?.reportType === 'annual' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <MetricStatCard
                  label={`${reportData.year} Income`}
                  amount={reportData.summary.totalIncome}
                  currency={displayCurrency}
                  accent="primary"
                  helperText={`Avg: ${formatCurrency(reportData.summary.avgMonthlyIncome, displayCurrency)}/active mo`}
                />
                <MetricStatCard
                  label={`${reportData.year} Expenses`}
                  amount={reportData.summary.totalExpense}
                  currency={displayCurrency}
                  accent="expense"
                  helperText={`Avg: ${formatCurrency(reportData.summary.avgMonthlyExpense, displayCurrency)}/active mo`}
                />
                <MetricStatCard
                  label="YTD Net Savings"
                  amount={reportData.summary.netSavings}
                  currency={displayCurrency}
                  accent={reportData.summary.netSavings >= 0 ? 'primary' : 'expense'}
                  helperText={`${reportData.summary.activeMonths}/12 active months`}
                />
                <MetricStatCard
                  label="Annual Savings Rate"
                  formattedValue={
                    reportData.summary.savingsRate !== null
                      ? `${reportData.summary.savingsRate}%`
                      : 'Insufficient data'
                  }
                  accent="ai"
                  helperText={`${reportData.summary.transactionCount} total records`}
                />
              </div>

              <ChartContainer
                title={`${reportData.year} Monthly Income vs. Expenses`}
                subtitle="12-month authoritative ledger timeline"
                isEmpty={reportData.summary.isEmpty}
              >
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={reportData.monthlySeries}
                      margin={{ top: 10, right: 12, left: 4, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--cl-border)" vertical={false} />
                      <XAxis dataKey="label" stroke="var(--cl-text-muted)" fontSize={11} tickLine={false} />
                      <YAxis
                        stroke="var(--cl-text-muted)"
                        fontSize={11}
                        tickLine={false}
                        width={60}
                        tickFormatter={(v: number) => formatCompactAxis(v, displayCurrency)}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: 'var(--cl-surface)',
                          borderColor: 'var(--cl-border-strong)',
                          borderRadius: '10px',
                          fontSize: '12px',
                          color: 'var(--cl-text)',
                        }}
                        formatter={(v: unknown) => [formatCurrency(Number(v), displayCurrency), '']}
                      />
                      <Bar
                        dataKey="income"
                        name="Income"
                        fill="var(--cl-primary)"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={24}
                        isAnimationActive={false}
                      />
                      <Bar
                        dataKey="expense"
                        name="Expenses"
                        fill="var(--cl-expense)"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={24}
                        isAnimationActive={false}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </ChartContainer>
            </div>
          )}

          {/* SPENDING SUMMARY */}
          {activeTab === 'spending' && reportData?.reportType === 'spending' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <MetricStatCard
                  label="Net Spending"
                  amount={reportData.summary.netSpending}
                  currency={displayCurrency}
                  accent="expense"
                  helperText={`${reportData.filters.startDate} → ${reportData.filters.endDate}`}
                />
                <MetricStatCard
                  label="Average Outlay"
                  amount={reportData.summary.averageTransaction}
                  currency={displayCurrency}
                  accent="neutral"
                  helperText={`${reportData.summary.transactionCount} expense/refund rows`}
                />
                <MetricStatCard
                  label="Fixed Commitments"
                  amount={reportData.summary.fixedAmount}
                  currency={displayCurrency}
                  accent="ai"
                  helperText="Rent, bills, utilities, insurance"
                />
                <MetricStatCard
                  label="Discretionary Spend"
                  amount={reportData.summary.discretionaryAmount}
                  currency={displayCurrency}
                  accent="warning"
                  helperText="Variable lifestyle & shopping"
                />
              </div>

              {reportData.summary.isEmpty ? (
                <FinancialCard>
                  <EmptyState
                    icon={<FileText className="w-6 h-6" />}
                    title="No expenses found in this date range"
                    description="Expand the start/end date filters or clear the account filter to inspect spending."
                  />
                </FinancialCard>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <FinancialCard title="Top Merchants" padding="none">
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] text-[11px] text-[var(--cl-text-muted)] uppercase">
                            <th className="py-2.5 px-4 text-left">Merchant</th>
                            <th className="py-2.5 px-4 text-right">Tx</th>
                            <th className="py-2.5 px-4 text-right">Total</th>
                            <th className="py-2.5 px-4 text-right">Share</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--cl-border)] font-mono">
                          {reportData.topMerchants.map((m: any) => (
                            <tr key={m.merchant}>
                              <td className="py-2.5 px-4 font-sans font-medium text-[var(--cl-text)]">
                                {m.merchant}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text-muted)]">
                                {m.count}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text)] font-semibold">
                                {formatCurrency(m.amount, displayCurrency)}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text-secondary)]">
                                {m.sharePct}%
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </FinancialCard>

                  <FinancialCard title="Payment Methods" padding="none">
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] text-[11px] text-[var(--cl-text-muted)] uppercase">
                            <th className="py-2.5 px-4 text-left">Method</th>
                            <th className="py-2.5 px-4 text-right">Tx</th>
                            <th className="py-2.5 px-4 text-right">Amount</th>
                            <th className="py-2.5 px-4 text-right">Share</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--cl-border)] font-mono">
                          {reportData.paymentMethods.map((p: any) => (
                            <tr key={p.method}>
                              <td className="py-2.5 px-4 font-sans font-medium text-[var(--cl-text)]">
                                {p.method}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text-muted)]">
                                {p.count}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text)] font-semibold">
                                {formatCurrency(p.amount, displayCurrency)}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text-secondary)]">
                                {p.sharePct}%
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </FinancialCard>
                </div>
              )}
            </div>
          )}

          {/* NET WORTH REPORT */}
          {activeTab === 'net-worth' && reportData?.reportType === 'net-worth' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <MetricStatCard
                  label="Total Net Worth"
                  amount={reportData.summary.netWorth}
                  currency={displayCurrency}
                  accent={reportData.summary.netWorth >= 0 ? 'primary' : 'expense'}
                  helperText={`As of ${reportData.asOfDate}`}
                />
                <MetricStatCard
                  label="Total Assets"
                  amount={reportData.summary.totalAssets}
                  currency={displayCurrency}
                  accent="primary"
                  helperText={`Liquid: ${formatCurrency(reportData.summary.liquidAssets, displayCurrency)}`}
                />
                <MetricStatCard
                  label="Account Liabilities"
                  amount={reportData.summary.totalAccountLiabilities}
                  currency={displayCurrency}
                  accent="warning"
                  helperText={`${reportData.summary.activeAccountCount} active ${reportData.summary.activeAccountCount === 1 ? 'account' : 'accounts'}`}
                />
                <MetricStatCard
                  label="Loan Principal Owed"
                  amount={reportData.summary.totalLoanLiabilities}
                  currency={displayCurrency}
                  accent="expense"
                  helperText={`${reportData.summary.activeLoanCount} active ${reportData.summary.activeLoanCount === 1 ? 'loan' : 'loans'}`}
                />
              </div>

              {reportData.hasMultipleCurrencies && (
                <FinancialCard
                  title="Per-Currency Balance Sheet Partition"
                  subtitle="Balances held across distinct ISO currencies are disclosed separately."
                  padding="sm"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {reportData.accountsByCurrency.map((c: any) => (
                      <div
                        key={c.currency}
                        className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] font-mono text-xs space-y-1"
                      >
                        <div className="flex justify-between font-bold text-[var(--cl-text)]">
                          <span>{c.currency}</span>
                          <span>{c.accountCount} acct</span>
                        </div>
                        <p className="text-[var(--cl-primary)]">
                          Assets: {formatCurrency(c.assets, c.currency)}
                        </p>
                        <p className="text-[var(--cl-expense)]">
                          Liabilities: {formatCurrency(c.liabilities, c.currency)}
                        </p>
                      </div>
                    ))}
                  </div>
                </FinancialCard>
              )}

              <FinancialCard title="Active Accounts & Liabilities" padding="none">
                {reportData.accounts.length === 0 ? (
                  <div className="p-6">
                    <EmptyState
                      icon={<Landmark className="w-6 h-6" />}
                      title="No active accounts on balance sheet"
                      description="Add a checking, savings, investment, or credit account to compute net worth."
                    />
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] text-[11px] text-[var(--cl-text-muted)] uppercase">
                          <th className="py-2.5 px-4 text-left">Account</th>
                          <th className="py-2.5 px-4 text-left">Institution</th>
                          <th className="py-2.5 px-4 text-left">Type</th>
                          <th className="py-2.5 px-4 text-right">Current Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--cl-border)]">
                        {reportData.accounts.map((a: any) => (
                          <tr key={a.id}>
                            <td className="py-2.5 px-4 font-medium text-[var(--cl-text)]">
                              {a.name}
                            </td>
                            <td className="py-2.5 px-4 text-[var(--cl-text-secondary)]">
                              {a.institution}
                            </td>
                            <td className="py-2.5 px-4">
                              <StatusBadge tone="neutral">{a.accountType}</StatusBadge>
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono font-semibold text-[var(--cl-text)]">
                              {formatCurrency(a.currentBalance, a.currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </FinancialCard>
            </div>
          )}

          {/* BUDGET REPORT */}
          {activeTab === 'budget' && reportData?.reportType === 'budget' && (
            <div className="space-y-6">
              {!reportData.hasBudget ? (
                <FinancialCard>
                  <EmptyState
                    icon={<PiggyBank className="w-6 h-6" />}
                    title={`No budget configured for ${reportData.month}`}
                    description="Create a monthly budget in the Budgets module to generate adherence, rollover, and variance reports."
                  />
                </FinancialCard>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                    <MetricStatCard
                      label="Effective Budget"
                      amount={reportData.summary.effectiveBudget}
                      currency={displayCurrency}
                      accent="ai"
                      helperText={
                        reportData.summary.rolloverCarryIn > 0
                          ? `Includes ${formatCurrency(reportData.summary.rolloverCarryIn, displayCurrency)} rollover`
                          : 'Configured monthly cap'
                      }
                    />
                    <MetricStatCard
                      label="Recorded Spend"
                      amount={reportData.summary.spentAmount}
                      currency={displayCurrency}
                      accent="expense"
                      helperText={`${reportData.summary.utilizationPct}% utilized`}
                    />
                    <MetricStatCard
                      label="Remaining Headroom"
                      amount={reportData.summary.remainingAmount}
                      currency={displayCurrency}
                      accent="primary"
                      helperText={`Status: ${reportData.summary.status}`}
                    />
                    <MetricStatCard
                      label="Overspend"
                      amount={reportData.summary.overspendAmount}
                      currency={displayCurrency}
                      accent={reportData.summary.overspendAmount > 0 ? 'expense' : 'neutral'}
                      helperText={`${reportData.alerts.length} active budget alert(s)`}
                    />
                  </div>

                  <FinancialCard title="Category Variance Ledger" padding="none">
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] text-[11px] text-[var(--cl-text-muted)] uppercase">
                            <th className="py-2.5 px-4 text-left">Category</th>
                            <th className="py-2.5 px-4 text-right">Allocated</th>
                            <th className="py-2.5 px-4 text-right">Spent</th>
                            <th className="py-2.5 px-4 text-right">Remaining</th>
                            <th className="py-2.5 px-4 text-right">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--cl-border)] font-mono">
                          {reportData.categories.map((c: any) => (
                            <tr key={c.category}>
                              <td className="py-2.5 px-4 font-sans font-medium text-[var(--cl-text)]">
                                {c.category}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text-secondary)]">
                                {formatCurrency(c.allocated, displayCurrency)}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text)] font-semibold">
                                {formatCurrency(c.spent, displayCurrency)}
                              </td>
                              <td className="py-2.5 px-4 text-right text-[var(--cl-text-secondary)]">
                                {formatCurrency(c.remaining, displayCurrency)}
                              </td>
                              <td className="py-2.5 px-4 text-right">
                                <StatusBadge
                                  tone={
                                    c.status === 'EXCEEDED'
                                      ? 'negative'
                                      : c.status === 'CRITICAL' || c.status === 'CAUTION'
                                        ? 'warning'
                                        : 'positive'
                                  }
                                >
                                  {c.utilizationPct}% · {c.status}
                                </StatusBadge>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </FinancialCard>
                </>
              )}
            </div>
          )}

          {/* NOTIFICATIONS & PREFERENCES CENTER */}
          {activeTab === 'notifications' && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6" data-testid="notifications-center">
              <div className="lg:col-span-2 space-y-4">
                <FinancialCard
                  title={`Persistent Alert Inbox (${notificationsList.length})`}
                  subtitle="Durable per-user alerts with read/unread toggle and database-level delivery deduplication"
                  action={
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        isLoading={isSyncingAlerts}
                        leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                        onClick={handleSyncAlerts}
                        data-testid="sync-alerts-btn"
                      >
                        Sync Ledger Alerts
                      </Button>
                      {unreadCount > 0 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          leftIcon={<CheckCheck className="w-3.5 h-3.5" />}
                          onClick={handleMarkAllRead}
                        >
                          Mark All Read
                        </Button>
                      )}
                    </div>
                  }
                >
                  <div className="flex items-center gap-1.5 mb-4">
                    {(['all', 'unread', 'read'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setNotifFilter(f)}
                        className={`px-3 py-1 rounded-[var(--cl-radius-sm)] text-xs font-semibold border transition-colors cursor-pointer capitalize ${
                          notifFilter === f
                            ? 'bg-[var(--cl-surface-2)] border-[var(--cl-primary)] text-[var(--cl-text)]'
                            : 'bg-transparent border-[var(--cl-border)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>

                  {notificationsList.length === 0 ? (
                    <EmptyState
                      icon={<BellOff className="w-6 h-6" />}
                      title="No notifications in this view"
                      description="Click Sync Ledger Alerts to scan for overdue bills, exceeded budgets, or flagged spending anomalies."
                      actionLabel="Sync Ledger Alerts"
                      onAction={handleSyncAlerts}
                    />
                  ) : (
                    <div className="space-y-2.5">
                      {notificationsList.map((n) => (
                        <div
                          key={n.id}
                          data-testid={`notif-row-${n.id}`}
                          className={`p-3.5 rounded-[var(--cl-radius-md)] border flex flex-col sm:flex-row sm:items-start justify-between gap-3 ${
                            !n.isRead
                              ? 'bg-[var(--cl-primary-subtle)]/40 border-[var(--cl-primary-border)]'
                              : 'bg-[var(--cl-bg-elevated)] border-[var(--cl-border)]'
                          }`}
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <StatusBadge
                                tone={
                                  n.severity === 'ALERT'
                                    ? 'negative'
                                    : n.severity === 'WARNING'
                                      ? 'warning'
                                      : 'info'
                                }
                              >
                                {n.type}
                              </StatusBadge>
                              {!n.isRead && <StatusBadge tone="positive">UNREAD</StatusBadge>}
                              <span className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                                {formatDate(n.timestamp)}
                              </span>
                            </div>
                            <h4 className="text-xs font-semibold text-[var(--cl-text)]">
                              {n.title}
                            </h4>
                            <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
                              {n.message}
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => handleToggleRead(n)}
                            >
                              {n.isRead ? 'Mark Unread' : 'Mark Read'}
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Delete notification ${n.title}`}
                              onClick={() => handleDeleteNotif(n.id)}
                            >
                              <Trash2 className="w-3.5 h-3.5 text-[var(--cl-text-muted)]" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </FinancialCard>
              </div>

              <div className="space-y-4">
                <FinancialCard
                  title="Notification Preferences"
                  subtitle="Saved durably in PostgreSQL"
                  data-testid="notification-preferences-card"
                >
                  {preferences && (
                    <div className="space-y-2.5">
                      {(
                        [
                          { key: 'inAppEnabled', label: 'In-App Inbox Delivery' },
                          { key: 'budgetAlerts', label: 'Budget Cap & Overspend Alerts' },
                          { key: 'billReminders', label: 'Overdue & Upcoming Bill Reminders' },
                          { key: 'anomalyAlerts', label: 'Spending Anomaly Alerts' },
                          { key: 'subscriptionRenewals', label: 'Subscription Renewal Notices' },
                          { key: 'goalMilestones', label: 'Savings Goal Pacing Alerts' },
                        ] as const
                      ).map((item) => (
                        <label
                          key={item.key}
                          className="flex items-center justify-between gap-3 p-2.5 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] cursor-pointer"
                        >
                          <span className="text-xs font-medium text-[var(--cl-text)]">
                            {item.label}
                          </span>
                          <input
                            type="checkbox"
                            disabled={isSavingPrefs}
                            checked={preferences[item.key]}
                            onChange={() => handleTogglePreference(item.key)}
                            className="h-4 w-4 accent-[var(--cl-primary)] cursor-pointer"
                          />
                        </label>
                      ))}
                      <div className="flex items-center justify-between gap-3 p-2.5 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] opacity-80">
                        <span className="text-xs font-medium text-[var(--cl-text)]">
                          Critical Security Alerts
                        </span>
                        <StatusBadge tone="positive">ALWAYS ON</StatusBadge>
                      </div>
                    </div>
                  )}
                </FinancialCard>

                <FinancialCard
                  title="Channel Delivery Capabilities"
                  subtitle="Transparent provider readiness (never claims unconfigured external delivery)"
                  data-testid="delivery-capabilities-card"
                >
                  <div className="space-y-2.5 text-xs">
                    <div className="p-3 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--cl-text)] flex items-center gap-1.5">
                          <Bell className="w-3.5 h-3.5 text-[var(--cl-primary)]" />
                          In-App Inbox
                        </span>
                        <StatusBadge tone="positive">ACTIVE</StatusBadge>
                      </div>
                      <p className="text-[11px] text-[var(--cl-text-muted)]">
                        {deliveryCaps?.inApp.provider || 'Persistent Database Inbox'}
                      </p>
                    </div>

                    <div className="p-3 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--cl-text)] flex items-center gap-1.5">
                          <Mail className="w-3.5 h-3.5 text-[var(--cl-text-muted)]" />
                          Email Alerts
                        </span>
                        <StatusBadge tone={deliveryCaps?.email.available ? 'positive' : 'neutral'}>
                          {deliveryCaps?.email.available ? 'CONFIGURED' : 'NOT CONFIGURED'}
                        </StatusBadge>
                      </div>
                      <p className="text-[11px] text-[var(--cl-text-muted)] leading-relaxed">
                        {deliveryCaps?.email.note}
                      </p>
                    </div>

                    <div className="p-3 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--cl-text)] flex items-center gap-1.5">
                          <Smartphone className="w-3.5 h-3.5 text-[var(--cl-text-muted)]" />
                          Web Push
                        </span>
                        <StatusBadge tone="neutral">NOT CONFIGURED</StatusBadge>
                      </div>
                      <p className="text-[11px] text-[var(--cl-text-muted)] leading-relaxed">
                        {deliveryCaps?.push.note}
                      </p>
                    </div>
                  </div>
                </FinancialCard>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
