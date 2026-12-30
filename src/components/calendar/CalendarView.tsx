import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Calendar as CalendarIcon,
  Download,
  ChevronLeft,
  ChevronRight,
  Clock,
  CheckCircle2,
  AlertCircle,
  Bell,
  ArrowRight,
  Globe,
  Filter,
  Receipt,
  Repeat,
  Landmark,
  TrendingUp,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatCurrency, formatDate } from '../../lib/utils';
import { useAuth } from '../../context/AuthContext';
import {
  Button,
  EmptyState,
  ErrorState,
  FinancialCard,
  MetricStatCard,
  StatusBadge,
} from '../ui';
import { MetricCardsGridSkeleton } from '../common/Skeleton';

interface CalendarEvent {
  id: string;
  title: string;
  category: 'BILL' | 'SUBSCRIPTION' | 'LOAN_EMI' | 'INCOME';
  amount: number;
  currency: string;
  date: string;
  status: 'OVERDUE' | 'DUE_SOON' | 'UPCOMING' | 'PAID' | 'COMPLETED' | 'SKIPPED' | 'CANCELLED';
  entityId: string;
  merchant?: string;
  accountId?: string;
  accountName?: string;
  frequency?: string;
  notes?: string;
  reminderDaysBefore: number;
  reminderDate: string;
  isReminderActive: boolean;
  daysUntilDue: number;
  isCarryOverOverdue?: boolean;
}

interface CalendarResponse {
  month: string;
  monthLabel: string;
  timezone: string;
  today: string;
  currency: string;
  daysInMonth: number;
  firstWeekdayMondayIndex: number;
  prevMonth: string;
  nextMonth: string;
  events: CalendarEvent[];
  upcomingReminders: Array<{
    id: string;
    title: string;
    category: 'BILL' | 'SUBSCRIPTION' | 'LOAN_EMI' | 'INCOME';
    amount: number;
    currency: string;
    date: string;
    status: string;
    entityId: string;
    reminderDaysBefore: number;
    reminderDate: string;
    daysUntilDue: number;
  }>;
  summary: {
    totalEvents: number;
    totalPayable: number;
    paidAmount: number;
    recordedInflows: number;
    overdueCount: number;
    dueSoonCount: number;
    upcomingCount: number;
    paidCount: number;
    reminderCount: number;
  };
}

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function detectBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function getCurrentMonthForTz(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    if (y && m) return `${y}-${m}`;
  } catch {}
  return new Date().toISOString().slice(0, 7);
}

function addDaysIso(isoDate: string, delta: number): string {
  const dt = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

export const CalendarView: React.FC = () => {
  const { currency, setActiveTab } = useAuth();
  const browserTz = useMemo(() => detectBrowserTimeZone(), []);
  const [selectedTz, setSelectedTz] = useState<string>(browserTz);
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getCurrentMonthForTz(browserTz));
  const [activeView, setActiveView] = useState<'month' | 'week' | 'timeline'>('month');
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | 'OVERDUE' | 'DUE_SOON' | 'UPCOMING' | 'PAID'
  >('ALL');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [weekOffset, setWeekOffset] = useState<number>(0);

  const [calendarData, setCalendarData] = useState<CalendarResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ tone: 'positive' | 'negative'; text: string } | null>(
    null
  );

  const timezoneOptions = useMemo(() => {
    const presets = [
      browserTz,
      'UTC',
      'Asia/Kolkata',
      'America/New_York',
      'America/Los_Angeles',
      'Europe/London',
      'Europe/Berlin',
      'Asia/Tokyo',
      'Australia/Sydney',
    ];
    return Array.from(new Set(presets));
  }, [browserTz]);

  const fetchCalendar = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const data = await api.getCalendarEvents(selectedMonth, selectedTz);
      setCalendarData(data);
    } catch (err: unknown) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to load financial calendar events.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [selectedMonth, selectedTz]);

  useEffect(() => {
    fetchCalendar();
  }, [fetchCalendar, currency]);

  const handleExportIcs = async () => {
    try {
      setIsExporting(true);
      setFeedback(null);
      await api.downloadCalendarIcs({ month: selectedMonth, tz: selectedTz });
      setFeedback({
        tone: 'positive',
        text: `Exported RFC 5545 calendar (${selectedMonth}, ${selectedTz}) with all-day dates and VALARM reminders.`,
      });
    } catch (err: unknown) {
      setFeedback({
        tone: 'negative',
        text: err instanceof Error ? err.message : 'Failed to export .ics calendar.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const navigateToModule = (category: CalendarEvent['category']) => {
    if (category === 'BILL') setActiveTab('bills');
    else if (category === 'SUBSCRIPTION') setActiveTab('subscriptions');
    else if (category === 'LOAN_EMI') setActiveTab('debt');
    else setActiveTab('transactions');
  };

  const displayCurrency = calendarData?.currency || currency;

  const filteredEvents = useMemo(() => {
    const list = calendarData?.events || [];
    if (statusFilter === 'ALL') return list;
    if (statusFilter === 'PAID') {
      return list.filter((e) => e.status === 'PAID' || e.status === 'COMPLETED');
    }
    return list.filter((e) => e.status === statusFilter);
  }, [calendarData, statusFilter]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const evt of filteredEvents) {
      const key = evt.date.slice(0, 10);
      const arr = map.get(key) || [];
      arr.push(evt);
      map.set(key, arr);
    }
    return map;
  }, [filteredEvents]);

  const carryOverOverdueEvents = useMemo(
    () => filteredEvents.filter((e) => e.isCarryOverOverdue),
    [filteredEvents]
  );

  // Rolling 7-day window anchored around today (or 1st of selected month if viewing another month)
  const weekDays = useMemo(() => {
    const today = calendarData?.today || new Date().toISOString().slice(0, 10);
    const anchor = today.startsWith(selectedMonth) ? today : `${selectedMonth}-01`;
    const base = addDaysIso(anchor, weekOffset * 7);
    return Array.from({ length: 7 }, (_, i) => addDaysIso(base, i));
  }, [calendarData?.today, selectedMonth, weekOffset]);

  const selectedDayEvents = useMemo(() => {
    if (!selectedDate) return [];
    return eventsByDate.get(selectedDate) || [];
  }, [selectedDate, eventsByDate]);

  const getCategoryMeta = (cat: CalendarEvent['category']) => {
    switch (cat) {
      case 'BILL':
        return { label: 'Bill', tone: 'warning' as const, Icon: Receipt };
      case 'SUBSCRIPTION':
        return { label: 'Subscription', tone: 'info' as const, Icon: Repeat };
      case 'LOAN_EMI':
        return { label: 'Loan EMI', tone: 'negative' as const, Icon: Landmark };
      case 'INCOME':
        return { label: 'Income', tone: 'positive' as const, Icon: TrendingUp };
    }
  };

  const getStatusBadge = (status: CalendarEvent['status']) => {
    switch (status) {
      case 'OVERDUE':
        return (
          <StatusBadge tone="negative">
            <AlertCircle className="w-3 h-3" /> Overdue
          </StatusBadge>
        );
      case 'DUE_SOON':
        return (
          <StatusBadge tone="warning">
            <Clock className="w-3 h-3" /> Due Soon
          </StatusBadge>
        );
      case 'PAID':
      case 'COMPLETED':
        return (
          <StatusBadge tone="positive">
            <CheckCircle2 className="w-3 h-3" /> {status === 'PAID' ? 'Paid' : 'Recorded'}
          </StatusBadge>
        );
      case 'SKIPPED':
      case 'CANCELLED':
        return <StatusBadge tone="neutral">{status}</StatusBadge>;
      default:
        return <StatusBadge tone="neutral">Upcoming</StatusBadge>;
    }
  };

  const handleJumpToday = () => {
    const currMonth = getCurrentMonthForTz(selectedTz);
    setSelectedMonth(currMonth);
    setWeekOffset(0);
    setSelectedDate(calendarData?.today || null);
  };

  return (
    <div className="space-y-6 pb-12" data-testid="calendar-view">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl font-bold text-[var(--cl-text)] tracking-tight">
              Financial Calendar & Obligations
            </h1>
            <StatusBadge tone="info">RFC 5545 .ICS</StatusBadge>
          </div>
          <p className="text-xs text-[var(--cl-text-muted)] mt-1">
            Authoritative schedule of bills, subscriptions, loan EMIs, reminders, and recorded
            income in your selected time zone
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface)] border border-[var(--cl-border)]">
            <Globe className="w-3.5 h-3.5 text-[var(--cl-text-muted)] shrink-0" />
            <label htmlFor="calendar-timezone-select" className="sr-only">
              Calendar time zone
            </label>
            <select
              id="calendar-timezone-select"
              data-testid="calendar-timezone-select"
              value={selectedTz}
              onChange={(e) => setSelectedTz(e.target.value)}
              className="bg-transparent text-xs font-mono text-[var(--cl-text)] focus:outline-none cursor-pointer"
            >
              {timezoneOptions.map((tz) => (
                <option
                  key={tz}
                  value={tz}
                  className="bg-[var(--cl-surface)] text-[var(--cl-text)]"
                >
                  {tz === browserTz ? `${tz} (Local)` : tz}
                </option>
              ))}
            </select>
          </div>

          <Button
            variant="secondary"
            size="sm"
            onClick={handleExportIcs}
            disabled={isExporting}
            data-testid="calendar-export-ics-btn"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isExporting ? 'Exporting...' : 'Export .ICS'}</span>
          </Button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          data-testid="calendar-feedback-banner"
          className={`flex items-center justify-between gap-3 px-4 py-2.5 rounded-[var(--cl-radius-md)] border text-xs ${
            feedback.tone === 'positive'
              ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)] text-[var(--cl-primary)]'
              : 'bg-[var(--cl-expense-subtle)] border-[var(--cl-expense-border)] text-[var(--cl-expense)]'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] font-semibold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Metrics */}
      {isLoading && !calendarData ? (
        <MetricCardsGridSkeleton count={4} />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricStatCard
            label="Payable This Month"
            amount={calendarData?.summary.totalPayable || 0}
            currency={displayCurrency}
            helperText={`${calendarData?.summary.paidCount || 0} settled · ${formatCurrency(
              calendarData?.summary.paidAmount || 0,
              displayCurrency
            )} paid`}
            accent="neutral"
            data-testid="calendar-metric-payable"
          />
          <MetricStatCard
            label="Active Reminders"
            formattedValue={String(calendarData?.summary.reminderCount || 0)}
            helperText={`${calendarData?.summary.dueSoonCount || 0} due soon · ${calendarData?.summary.overdueCount || 0} overdue`}
            accent={(calendarData?.summary.reminderCount || 0) > 0 ? 'warning' : 'neutral'}
            data-testid="calendar-metric-reminders"
          />
          <MetricStatCard
            label="Overdue Obligations"
            formattedValue={String(calendarData?.summary.overdueCount || 0)}
            helperText={
              (calendarData?.summary.overdueCount || 0) > 0
                ? 'Requires attention'
                : 'All obligations current'
            }
            accent={(calendarData?.summary.overdueCount || 0) > 0 ? 'expense' : 'primary'}
            data-testid="calendar-metric-overdue"
          />
          <MetricStatCard
            label="Recorded Inflows"
            amount={calendarData?.summary.recordedInflows || 0}
            currency={displayCurrency}
            helperText="Verified income transactions in month"
            accent="primary"
            data-testid="calendar-metric-inflows"
          />
        </div>
      )}

      {/* Active Reminders Strip */}
      {calendarData && calendarData.upcomingReminders.length > 0 && (
        <FinancialCard
          title="Upcoming Reminders"
          subtitle={`Obligations inside their reminder lead window as of ${calendarData.today} (${calendarData.timezone})`}
          action={<Bell className="w-4 h-4 text-[var(--cl-warning)]" />}
          data-testid="calendar-reminders-panel"
        >
          <div className="divide-y divide-[var(--cl-border)] -mx-5 -mb-5">
            {calendarData.upcomingReminders.slice(0, 5).map((rem) => (
              <div
                key={rem.id}
                className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-[var(--cl-surface-hover)] transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <StatusBadge tone={rem.daysUntilDue < 0 ? 'negative' : 'warning'}>
                    {rem.daysUntilDue < 0
                      ? `${Math.abs(rem.daysUntilDue)}d overdue`
                      : rem.daysUntilDue === 0
                        ? 'Due today'
                        : `In ${rem.daysUntilDue}d`}
                  </StatusBadge>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--cl-text)] truncate">
                      {rem.title}
                    </p>
                    <p className="text-[11px] text-[var(--cl-text-muted)]">
                      Due {rem.date} · Reminder lead: {rem.reminderDaysBefore}d
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-xs font-mono font-semibold text-[var(--cl-text)] tabular-nums">
                    {formatCurrency(rem.amount, rem.currency)}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => navigateToModule(rem.category)}
                  >
                    <span>Open</span>
                    <ArrowRight className="w-3 h-3" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </FinancialCard>
      )}

      {/* Navigation & View Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border)]">
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (calendarData?.prevMonth) setSelectedMonth(calendarData.prevMonth);
              setSelectedDate(null);
            }}
            aria-label="Previous month"
            data-testid="calendar-prev-month"
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <span
            className="min-w-[140px] text-center text-sm font-semibold text-[var(--cl-text)]"
            data-testid="calendar-month-label"
          >
            {calendarData?.monthLabel || selectedMonth}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (calendarData?.nextMonth) setSelectedMonth(calendarData.nextMonth);
              setSelectedDate(null);
            }}
            aria-label="Next month"
            data-testid="calendar-next-month"
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleJumpToday}
            data-testid="calendar-today-btn"
          >
            Today
          </Button>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div
            className="inline-flex rounded-[var(--cl-radius-md)] p-0.5 bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]"
            role="tablist"
            aria-label="Calendar view mode"
          >
            {(
              [
                { id: 'month', label: 'Month' },
                { id: 'week', label: 'Week' },
                { id: 'timeline', label: 'Timeline' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeView === tab.id}
                data-testid={`calendar-tab-${tab.id}`}
                onClick={() => setActiveView(tab.id)}
                className={`px-3 py-1 rounded-[var(--cl-radius-sm)] text-xs font-medium transition-colors cursor-pointer ${
                  activeView === tab.id
                    ? 'bg-[var(--cl-primary)] text-[var(--cl-bg)] font-semibold'
                    : 'text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
            <Filter className="w-3.5 h-3.5 text-[var(--cl-text-muted)]" />
            <label htmlFor="calendar-status-filter" className="sr-only">
              Filter by status
            </label>
            <select
              id="calendar-status-filter"
              data-testid="calendar-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              className="bg-transparent text-xs text-[var(--cl-text)] focus:outline-none cursor-pointer"
            >
              <option value="ALL" className="bg-[var(--cl-surface)]">
                All Statuses
              </option>
              <option value="OVERDUE" className="bg-[var(--cl-surface)]">
                Overdue
              </option>
              <option value="DUE_SOON" className="bg-[var(--cl-surface)]">
                Due Soon
              </option>
              <option value="UPCOMING" className="bg-[var(--cl-surface)]">
                Upcoming
              </option>
              <option value="PAID" className="bg-[var(--cl-surface)]">
                Paid / Recorded
              </option>
            </select>
          </div>
        </div>
      </div>

      {/* Main Content */}
      {loadError ? (
        <ErrorState
          title="Could not load financial calendar"
          description={loadError}
          onRetry={fetchCalendar}
        />
      ) : isLoading && !calendarData ? (
        <FinancialCard>
          <div className="py-12 text-center text-xs font-mono text-[var(--cl-text-muted)]">
            Loading authoritative schedule for {selectedMonth}...
          </div>
        </FinancialCard>
      ) : activeView === 'month' && calendarData ? (
        <div className="space-y-4">
          {carryOverOverdueEvents.length > 0 && (
            <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--cl-expense)]">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>
                  {carryOverOverdueEvents.length} unpaid obligation
                  {carryOverOverdueEvents.length === 1 ? '' : 's'} carried over from earlier months
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {carryOverOverdueEvents.map((evt) => (
                  <button
                    key={evt.id}
                    type="button"
                    onClick={() => navigateToModule(evt.category)}
                    className="inline-flex items-center gap-2 px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-expense-border)] text-[11px] text-[var(--cl-text)] hover:border-[var(--cl-expense)] cursor-pointer"
                  >
                    <span className="font-medium">{evt.title}</span>
                    <span className="font-mono text-[var(--cl-expense)]">
                      {evt.date} · {formatCurrency(evt.amount, evt.currency)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <FinancialCard
            title={`${calendarData.monthLabel} Schedule`}
            subtitle={`${calendarData.daysInMonth} days · Today: ${calendarData.today} (${calendarData.timezone})`}
            data-testid="calendar-month-grid"
          >
            <div className="overflow-x-auto -mx-2 px-2">
              <div className="min-w-[640px]">
                <div className="grid grid-cols-7 gap-2 mb-2">
                  {WEEKDAY_HEADERS.map((day) => (
                    <div
                      key={day}
                      className="text-center py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)]"
                    >
                      {day}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-2">
                  {Array.from({ length: calendarData.firstWeekdayMondayIndex }, (_, idx) => (
                    <div
                      key={`pad-${idx}`}
                      aria-hidden="true"
                      className="min-h-[92px] rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)]/40 border border-dashed border-[var(--cl-border)]/50"
                    />
                  ))}

                  {Array.from({ length: calendarData.daysInMonth }, (_, i) => {
                    const dayNum = i + 1;
                    const dateStr = `${calendarData.month}-${String(dayNum).padStart(2, '0')}`;
                    const dayEvents = eventsByDate.get(dateStr) || [];
                    const isToday = dateStr === calendarData.today;
                    const isSelected = dateStr === selectedDate;

                    return (
                      <div
                        key={dateStr}
                        role="button"
                        tabIndex={0}
                        onClick={() => setSelectedDate(isSelected ? null : dateStr)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedDate(isSelected ? null : dateStr);
                          }
                        }}
                        data-testid={`calendar-day-${dateStr}`}
                        className={`min-h-[92px] p-2 rounded-[var(--cl-radius-md)] border transition-colors flex flex-col justify-between cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary)]'
                            : isToday
                              ? 'bg-[var(--cl-surface-2)] border-[var(--cl-primary-border)]'
                              : dayEvents.length > 0
                                ? 'bg-[var(--cl-bg-elevated)] border-[var(--cl-border-strong)] hover:border-[var(--cl-primary-border)]'
                                : 'bg-[var(--cl-bg-elevated)]/60 border-[var(--cl-border)] hover:border-[var(--cl-border-strong)]'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span
                            className={`text-xs font-mono font-semibold ${
                              isToday ? 'text-[var(--cl-primary)]' : 'text-[var(--cl-text)]'
                            }`}
                          >
                            {dayNum}
                          </span>
                          {isToday && (
                            <span className="text-[9px] font-mono uppercase font-bold px-1.5 py-0.5 rounded bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)]">
                              Today
                            </span>
                          )}
                        </div>

                        <div className="space-y-1 mt-1.5">
                          {dayEvents.slice(0, 2).map((evt) => (
                            <div
                              key={evt.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedDate(dateStr);
                              }}
                              className={`px-1.5 py-1 rounded-[var(--cl-radius-sm)] border text-[10px] truncate ${
                                evt.status === 'OVERDUE'
                                  ? 'bg-[var(--cl-expense-subtle)] border-[var(--cl-expense-border)] text-[var(--cl-expense)]'
                                  : evt.category === 'INCOME'
                                    ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)] text-[var(--cl-primary)]'
                                    : evt.status === 'DUE_SOON'
                                      ? 'bg-[var(--cl-warning-subtle)] border-[var(--cl-warning-border)] text-[var(--cl-warning)]'
                                      : 'bg-[var(--cl-surface)] border-[var(--cl-border)] text-[var(--cl-text)]'
                              }`}
                              title={`${evt.title} — ${formatCurrency(evt.amount, evt.currency)}`}
                            >
                              <div className="font-medium truncate">
                                {evt.title.replace(/\s*\((Bill Due|Renewal|Loan EMI)\)$/i, '')}
                              </div>
                              <div className="font-mono text-[9px] opacity-85">
                                {formatCurrency(evt.amount, evt.currency)}
                              </div>
                            </div>
                          ))}
                          {dayEvents.length > 2 && (
                            <div className="text-[10px] font-mono text-[var(--cl-text-muted)] px-1">
                              +{dayEvents.length - 2} more
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </FinancialCard>

          {selectedDate && (
            <FinancialCard
              title={`Schedule for ${formatDate(selectedDate)}`}
              subtitle={`${selectedDayEvents.length} item${selectedDayEvents.length === 1 ? '' : 's'} on ${selectedDate}`}
              action={
                <Button variant="ghost" size="sm" onClick={() => setSelectedDate(null)}>
                  Close
                </Button>
              }
              data-testid="calendar-day-detail"
            >
              {selectedDayEvents.length === 0 ? (
                <p className="text-xs text-[var(--cl-text-muted)]">
                  No scheduled bills, subscriptions, loan EMIs, or recorded income on this date.
                </p>
              ) : (
                <div className="divide-y divide-[var(--cl-border)] -mx-5 -mb-5">
                  {selectedDayEvents.map((evt) => {
                    const cat = getCategoryMeta(evt.category);
                    return (
                      <div
                        key={evt.id}
                        className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-[var(--cl-text)]">
                              {evt.title}
                            </span>
                            <StatusBadge tone={cat.tone}>{cat.label}</StatusBadge>
                            {getStatusBadge(evt.status)}
                          </div>
                          <p className="text-[11px] text-[var(--cl-text-muted)]">
                            {evt.notes || evt.merchant || 'Scheduled entry'}
                            {evt.reminderDaysBefore > 0
                              ? ` · Reminder ${evt.reminderDaysBefore}d before (${evt.reminderDate})`
                              : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span
                            className={`text-sm font-mono font-semibold tabular-nums ${
                              evt.category === 'INCOME'
                                ? 'text-[var(--cl-primary)]'
                                : 'text-[var(--cl-text)]'
                            }`}
                          >
                            {evt.category === 'INCOME' ? '+' : ''}
                            {formatCurrency(evt.amount, evt.currency)}
                          </span>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => navigateToModule(evt.category)}
                          >
                            <span>Manage</span>
                            <ArrowRight className="w-3 h-3" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </FinancialCard>
          )}
        </div>
      ) : activeView === 'week' && calendarData ? (
        <FinancialCard
          title="7-Day Schedule Window"
          subtitle={`${weekDays[0]} to ${weekDays[6]} (${calendarData.timezone})`}
          action={
            <div className="flex items-center gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => setWeekOffset((w) => w - 1)}>
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev Week</span>
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setWeekOffset((w) => w + 1)}>
                <span>Next Week</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </Button>
            </div>
          }
          data-testid="calendar-week-view"
        >
          <div className="grid grid-cols-1 md:grid-cols-7 gap-2.5">
            {weekDays.map((dateStr) => {
              const dayEvents = eventsByDate.get(dateStr) || [];
              const isToday = dateStr === calendarData.today;
              const weekdayLabel = new Intl.DateTimeFormat('en-US', {
                weekday: 'short',
                day: 'numeric',
                month: 'short',
                timeZone: 'UTC',
              }).format(new Date(`${dateStr}T00:00:00Z`));

              return (
                <div
                  key={dateStr}
                  className={`p-3 rounded-[var(--cl-radius-md)] border space-y-2 min-h-[140px] ${
                    isToday
                      ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)]'
                      : 'bg-[var(--cl-bg-elevated)] border-[var(--cl-border)]'
                  }`}
                >
                  <div className="flex items-center justify-between border-b border-[var(--cl-border)] pb-1.5">
                    <span className="text-xs font-semibold text-[var(--cl-text)]">
                      {weekdayLabel}
                    </span>
                    {isToday && <StatusBadge tone="positive">Today</StatusBadge>}
                  </div>

                  {dayEvents.length === 0 ? (
                    <p className="text-[11px] text-[var(--cl-text-muted)] pt-2">No events</p>
                  ) : (
                    <div className="space-y-1.5">
                      {dayEvents.map((evt) => (
                        <button
                          key={evt.id}
                          type="button"
                          onClick={() => navigateToModule(evt.category)}
                          className="w-full text-left p-2 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-border)] hover:border-[var(--cl-primary-border)] transition-colors cursor-pointer"
                        >
                          <div className="text-[11px] font-medium text-[var(--cl-text)] truncate">
                            {evt.title}
                          </div>
                          <div className="text-[10px] font-mono text-[var(--cl-text-secondary)] mt-0.5">
                            {formatCurrency(evt.amount, evt.currency)}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </FinancialCard>
      ) : (
        <FinancialCard
          title="Chronological Financial Timeline"
          subtitle={`${filteredEvents.length} scheduled item${filteredEvents.length === 1 ? '' : 's'} in ${calendarData?.monthLabel || selectedMonth}`}
          data-testid="calendar-timeline-view"
        >
          {filteredEvents.length === 0 ? (
            <EmptyState
              icon={<CalendarIcon className="w-6 h-6" />}
              title="No financial events in this period"
              description="Add recurring bills, subscriptions, active loans, or income transactions to populate your financial calendar."
              actionLabel="Manage Bills"
              onAction={() => setActiveTab('bills')}
            />
          ) : (
            <div className="divide-y divide-[var(--cl-border)] -mx-5 -mb-5">
              {filteredEvents.map((evt) => {
                const cat = getCategoryMeta(evt.category);
                const CatIcon = cat.Icon;
                return (
                  <div
                    key={evt.id}
                    className="px-5 py-3.5 hover:bg-[var(--cl-surface-hover)] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="p-2 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-[var(--cl-text-secondary)] mt-0.5 shrink-0">
                        <CatIcon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-xs font-semibold text-[var(--cl-text)]">
                            {evt.title}
                          </h4>
                          <StatusBadge tone={cat.tone}>{cat.label}</StatusBadge>
                          {getStatusBadge(evt.status)}
                        </div>
                        <p className="text-[11px] text-[var(--cl-text-muted)] mt-0.5">
                          {formatDate(evt.date)}
                          {evt.notes ? ` · ${evt.notes}` : ''}
                          {evt.reminderDaysBefore > 0 ? ` · Reminder ${evt.reminderDaysBefore}d before` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 self-end sm:self-center shrink-0">
                      <span
                        className={`font-mono text-sm font-semibold tabular-nums ${
                          evt.category === 'INCOME'
                            ? 'text-[var(--cl-primary)]'
                            : 'text-[var(--cl-text)]'
                        }`}
                      >
                        {evt.category === 'INCOME' ? '+' : ''}
                        {formatCurrency(evt.amount, evt.currency)}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => navigateToModule(evt.category)}
                        aria-label={`Open ${evt.title} module`}
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </FinancialCard>
      )}
    </div>
  );
};
