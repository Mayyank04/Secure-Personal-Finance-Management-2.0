import {
  DashboardData,
  Transaction,
  TransactionCategory,
  Budget,
  GoalContributionRecord,
  SavingsGoal,
  AIInsight,
  Anomaly,
  SpendingForecast,
  MultiHorizonSpendingForecast,
  CategoryPredictionResult,
  BudgetRecommendation,
  GoalRecommendation,
  RecurringTelemetry,
  WhatIfSimulationResult,
  AiTestCaseItem,
  BlockchainBlock,
  BlockchainRecord,
  VerificationResult,
} from '../types';

class ApiClient {
  private csrfTokenCache: string | null = null;

  private readCookie(name: string): string | null {
    if (typeof document === 'undefined' || !document.cookie) return null;
    const prefix = `${name}=`;
    const parts = document.cookie.split(';');
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        try {
          return decodeURIComponent(trimmed.slice(prefix.length));
        } catch {
          return trimmed.slice(prefix.length);
        }
      }
    }
    return null;
  }

  private getCsrfToken(): string | null {
    return this.readCookie('cl_csrf') || this.csrfTokenCache;
  }

  private async ensureCsrfToken(): Promise<string | null> {
    const existing = this.getCsrfToken();
    if (existing) return existing;
    try {
      const res = await fetch('/api/auth/csrf', {
        method: 'GET',
        credentials: 'include',
        headers: { 'X-Auth-Mode': 'cookie' },
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (typeof data?.csrfToken === 'string') {
          this.csrfTokenCache = data.csrfToken;
          return data.csrfToken;
        }
      }
    } catch {
      // ignore
    }
    return this.readCookie('cl_csrf');
  }

  private getHeaders(method: string, csrfToken?: string | null): HeadersInit {
    const upper = method.toUpperCase();
    const isMutating = upper !== 'GET' && upper !== 'HEAD' && upper !== 'OPTIONS';
    return {
      'Content-Type': 'application/json',
      'X-Auth-Mode': 'cookie',
      ...(isMutating && csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
    };
  }

  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const method = (options.method || 'GET').toUpperCase();
    const isMutating = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
    let csrfToken = isMutating ? this.getCsrfToken() : null;
    if (isMutating && !csrfToken) {
      csrfToken = await this.ensureCsrfToken();
    }

    const res = await fetch(endpoint, {
      ...options,
      credentials: 'include',
      headers: {
        ...this.getHeaders(method, csrfToken),
        ...options.headers,
      },
    });

    if (!res.ok) {
      let errMessage = 'A network or server error occurred.';
      let errCode: string | undefined;
      try {
        const text = await res.text();
        try {
          const errorData = JSON.parse(text);
          if (errorData.code) errCode = errorData.code;
          if (errorData.error) {
            if (typeof errorData.error === 'string') {
              errMessage = errorData.error;
            } else if (typeof errorData.error === 'object' && errorData.error.message) {
              errMessage = errorData.error.message;
              if (errorData.error.code) errCode = errorData.error.code;
            } else {
              errMessage = JSON.stringify(errorData.error);
            }
          } else if (errorData.message) {
            errMessage = errorData.message;
          }
          if (errorData.code && !errCode) errCode = errorData.code;
        } catch {
          if (
            text &&
            !text.includes('<!DOCTYPE') &&
            !text.includes('<html') &&
            text.trim().length > 0 &&
            text.length < 300
          ) {
            errMessage = text.trim();
          } else if (res.status === 404) {
            errMessage =
              'The requested endpoint was not found (404). Please check serverless routing.';
          } else if (res.status === 503) {
            errMessage =
              'Database service is temporarily unavailable. Please try again in a few moments.';
          } else if (res.status === 500) {
            errMessage =
              'An internal server error occurred (500). Please check server logs and try again.';
          }
        }
      } catch {
        // ignore read error
      }

      // Safe, actionable error message mapping
      if (
        errCode === 'DATABASE_INITIALIZATION_FAILED' ||
        errCode === 'DATABASE_QUERY_ERROR' ||
        errCode === 'DATABASE_WRITE_ERROR' ||
        res.status === 503
      ) {
        errMessage =
          'Database service is temporarily unavailable. Please try again in a few moments.';
      } else if (errCode === 'MISSING_SESSION_SECRET') {
        errMessage =
          'Authentication service is temporarily unavailable. Please contact administrator.';
      } else if (errCode === 'DUPLICATE_EMAIL') {
        errMessage =
          'An account with this email address already exists. Please sign in or use a different email.';
      } else if (errCode === 'INVALID_EMAIL') {
        errMessage = 'Please enter a valid email address.';
      } else if (errCode === 'WEAK_PASSWORD') {
        errMessage =
          errMessage ||
          'Password must be at least 8 characters long and contain uppercase, lowercase, numbers, and special characters.';
      } else if (errCode === 'MISSING_REQUIRED_FIELDS' || (res.status === 400 && !errMessage)) {
        errMessage = 'Please complete all required fields with valid information.';
      }

      if (res.status === 401) {
        const isAuthAttempt =
          endpoint.includes('/api/auth/login') ||
          endpoint.includes('/api/auth/mfa/challenge') ||
          endpoint.includes('/api/auth/register') ||
          endpoint.includes('/api/auth/me') ||
          endpoint.includes('/api/security/mfa/verify') ||
          endpoint.includes('/api/security/mfa/disable') ||
          endpoint.includes('/api/auth/password/change');
        if (!isAuthAttempt && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('fintech_unauthorized', {
              detail: { message: errMessage, code: errCode },
            })
          );
        }
      }

      const error: any = new Error(errMessage);
      error.status = res.status;
      error.code = errCode;
      throw error;
    }

    const payload = (await res.json()) as any;
    if (payload && typeof payload.csrfToken === 'string') {
      this.csrfTokenCache = payload.csrfToken;
    }
    return payload as T;
  }

  async register(data: { name: string; email: string; password: string; currency?: string }) {
    return this.request<{ authenticated?: boolean; user: any; profile: any; message?: string }>(
      '/api/auth/register',
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
  }

  async login(data: { email: string; password: string }) {
    return this.request<{
      authenticated?: boolean;
      mfaRequired?: boolean;
      mfaTicket?: string;
      email?: string;
      user?: any;
      profile?: any;
      message?: string;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async mfaChallenge(data: { mfaTicket: string; code: string }) {
    return this.request<{ authenticated?: boolean; user: any; profile: any; message: string }>(
      '/api/auth/mfa/challenge',
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
  }

  async demoSession() {
    return this.request<{ authenticated?: boolean; isDemoMode: boolean; user: any; profile: any }>(
      '/api/auth/demo-session',
      {
        method: 'POST',
      }
    );
  }

  async changePassword(data: { currentPassword: string; newPassword: string; mfaCode?: string }) {
    return this.request<{ message: string }>('/api/auth/password/change', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async forgotPassword(email: string) {
    return this.request<{ message: string }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  }

  async resetPassword(data: { token: string; newPassword: string }) {
    return this.request<{ message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async verifyEmail(token: string) {
    return this.request<{ message: string; isEmailVerified: boolean }>('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
  }

  async resendVerification() {
    return this.request<{ message: string }>('/api/auth/resend-verification', {
      method: 'POST',
    });
  }

  async deleteUserAccount(data: { password: string; mfaCode?: string }) {
    return this.request<{ message: string }>('/api/account/delete', {
      method: 'DELETE',
      body: JSON.stringify(data),
    });
  }

  async logout() {
    const result = await this.request<{ message: string }>('/api/auth/logout', { method: 'POST' });
    this.csrfTokenCache = null;
    return result;
  }

  async getSessionStatus() {
    return this.request<{ authenticated: boolean; user?: any; profile?: any; csrfToken?: string }>(
      '/api/auth/session'
    );
  }

  async getMe() {
    return this.request<{ user: any; profile: any }>('/api/auth/me');
  }

  async toggleMfa() {
    return this.request<{ mfaEnabled: boolean; message: string }>('/api/auth/mfa/toggle', {
      method: 'POST',
    });
  }

  async saveOnboarding(data: any) {
    return this.request<{ message: string; profile: any }>('/api/profile/onboarding', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async getCalendarEvents(month?: string, tz?: string) {
    const params = new URLSearchParams();
    if (month) params.set('month', month);
    if (tz) params.set('tz', tz);
    const qs = params.toString();
    return this.request<{
      month: string;
      monthLabel: string;
      timezone: string;
      today: string;
      currency: string;
      daysInMonth: number;
      firstWeekdayMondayIndex: number;
      prevMonth: string;
      nextMonth: string;
      events: Array<{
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
      }>;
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
    }>(`/api/calendar/events${qs ? `?${qs}` : ''}`);
  }

  async getNotifications(params?: { filter?: 'all' | 'unread' | 'read'; type?: string }) {
    const query = new URLSearchParams();
    if (params?.filter && params.filter !== 'all') query.set('filter', params.filter);
    if (params?.type) query.set('type', params.type);
    const qs = query.toString();
    return this.request<{
      notifications: import('../types').NotificationItem[];
      unreadCount: number;
      totalCount: number;
      preferences?: import('../types').NotificationPreferences;
      deliveryCapabilities?: import('../types').NotificationDeliveryCapabilities;
    }>(`/api/notifications${qs ? `?${qs}` : ''}`);
  }

  async markNotificationRead(id: string, isRead: boolean = true) {
    return this.request<{ message: string; notification: any }>(`/api/notifications/${id}/read`, {
      method: 'PATCH',
      body: JSON.stringify({ isRead }),
    });
  }

  async getNotificationPreferences() {
    return this.request<{
      preferences: import('../types').NotificationPreferences;
      deliveryCapabilities: import('../types').NotificationDeliveryCapabilities;
    }>('/api/notifications/preferences');
  }

  async updateNotificationPreferences(
    data: Partial<import('../types').NotificationPreferences>
  ) {
    return this.request<{
      message: string;
      preferences: import('../types').NotificationPreferences;
      deliveryCapabilities: import('../types').NotificationDeliveryCapabilities;
      providerNote?: string;
    }>('/api/notifications/preferences', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async syncLedgerNotifications() {
    return this.request<{
      createdCount: number;
      deduplicatedCount: number;
      suppressedCount: number;
      notifications: import('../types').NotificationItem[];
      deliveryCapabilities: import('../types').NotificationDeliveryCapabilities;
    }>('/api/notifications/sync-alerts', {
      method: 'POST',
    });
  }

  async markAllNotificationsRead() {
    return this.request<{ message: string; updatedCount: number }>(
      '/api/notifications/mark-all-read',
      {
        method: 'POST',
      }
    );
  }

  async deleteNotification(id: string) {
    return this.request<{ message: string }>(`/api/notifications/${id}`, {
      method: 'DELETE',
    });
  }

  async revokeAllSessions() {
    return this.request<{ message: string; count: number }>('/api/security/sessions/revoke-all', {
      method: 'POST',
    });
  }

  async getDashboard(params?: {
    period?: string;
    startDate?: string;
    endDate?: string;
    accountId?: string;
  }): Promise<DashboardData> {
    const search = new URLSearchParams();
    if (params?.period) search.set('period', params.period);
    if (params?.startDate) search.set('startDate', params.startDate);
    if (params?.endDate) search.set('endDate', params.endDate);
    if (params?.accountId && params.accountId !== 'ALL') search.set('accountId', params.accountId);
    const qs = search.toString();
    return this.request<DashboardData>(`/api/dashboard${qs ? `?${qs}` : ''}`);
  }

  async getTransactions(params: Record<string, string> = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.request<{
      transactions: Transaction[];
      pagination: { page: number; limit: number; totalCount: number; totalPages: number };
    }>(`/api/transactions${qs ? `?${qs}` : ''}`);
  }

  async previewCategorization(data: {
    description: string;
    amount?: number;
    type?: string;
  }): Promise<CategoryPredictionResult> {
    return this.request<CategoryPredictionResult>('/api/transactions/categorize-preview', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async createTransaction(data: Partial<Transaction>, idempotencyKey?: string) {
    return this.request<{
      message: string;
      transaction: Transaction;
      blockchainRecord: BlockchainRecord;
    }>('/api/transactions', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async createTransfer(
    data: {
      fromAccountId: string;
      toAccountId: string;
      amount: number;
      date?: string;
      description?: string;
      notes?: string;
    },
    idempotencyKey?: string
  ) {
    return this.request<{
      message: string;
      transferGroupId: string;
      outgoingTransaction: Transaction;
      incomingTransaction: Transaction;
      fromAccountBalance: number;
      toAccountBalance: number;
    }>('/api/transactions/transfer', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async reverseTransaction(id: string, reason?: string, idempotencyKey?: string) {
    return this.request<{
      message: string;
      reversedTransactionIds: string[];
      reversalTransactions: Transaction[];
      updatedAccounts: Array<{
        accountId: string;
        currentBalance: number;
        availableBalance: number;
      }>;
    }>(`/api/transactions/${id}/reverse`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify({ reason }),
    });
  }

  async updateTransaction(id: string, data: Partial<Transaction>) {
    return this.request<{ message: string; transaction: Transaction }>(`/api/transactions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async deleteTransaction(id: string) {
    return this.request<{ message: string; deletedTransactionIds?: string[] }>(
      `/api/transactions/${id}`,
      { method: 'DELETE' }
    );
  }

  async importTransactions(items: any[]) {
    return this.request<{ message: string; count: number }>('/api/transactions/import', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
  }

  async getBudgets() {
    return this.request<{ currency?: string; budgets: Budget[] }>('/api/budgets');
  }

  async updateBudget(id: string, data: Partial<Budget>) {
    return this.request<{ message: string; budget: Budget }>(`/api/budgets/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async createBudget(data: Partial<Budget>, idempotencyKey?: string) {
    return this.request<{ message: string; budget: Budget }>('/api/budgets', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async deleteBudget(id: string) {
    return this.request<{ message: string; id: string }>(`/api/budgets/${id}`, {
      method: 'DELETE',
    });
  }

  async getGoals() {
    return this.request<{
      goals: SavingsGoal[];
      summary?: {
        totalSaved: number;
        totalTarget: number;
        totalRemaining: number;
        overallProgressPercent: number;
        completedCount: number;
        activeCount: number;
        totalMonthlyCommitment: number;
        doubleCountingProtected: boolean;
        netWorthAccountingNote: string;
        overallocatedAccounts: Array<{
          accountId: string;
          accountName: string;
          accountBalance: number;
          earmarkedTotal: number;
        }>;
      };
    }>('/api/goals');
  }

  async getGoal(id: string) {
    return this.request<{ goal: SavingsGoal; contributions: GoalContributionRecord[] }>(
      `/api/goals/${id}`
    );
  }

  async createGoal(data: Partial<SavingsGoal>, idempotencyKey?: string) {
    return this.request<{ message: string; goal: SavingsGoal }>('/api/goals', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async updateGoal(id: string, data: Partial<SavingsGoal>) {
    return this.request<{ message: string; goal: SavingsGoal }>(`/api/goals/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async deleteGoal(id: string) {
    return this.request<{ message: string; id: string }>(`/api/goals/${id}`, {
      method: 'DELETE',
    });
  }

  async contributeToGoal(
    id: string,
    amount: number,
    options?: { accountId?: string; notes?: string; date?: string; idempotencyKey?: string }
  ) {
    return this.request<{
      message: string;
      goal: SavingsGoal;
      contributionId?: string;
      updatedAccountBalance?: number;
    }>(`/api/goals/${id}/contribute`, {
      method: 'POST',
      headers: options?.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
      body: JSON.stringify({
        amount,
        accountId: options?.accountId || undefined,
        notes: options?.notes || undefined,
        date: options?.date || undefined,
      }),
    });
  }

  async withdrawFromGoal(
    id: string,
    amount: number,
    options?: { accountId?: string; notes?: string; date?: string; idempotencyKey?: string }
  ) {
    return this.request<{
      message: string;
      goal: SavingsGoal;
      withdrawalId?: string;
      updatedAccountBalance?: number;
    }>(`/api/goals/${id}/withdraw`, {
      method: 'POST',
      headers: options?.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
      body: JSON.stringify({
        amount,
        accountId: options?.accountId || undefined,
        notes: options?.notes || undefined,
        date: options?.date || undefined,
      }),
    });
  }

  async getInsights() {
    return this.request<{ insights: AIInsight[] }>('/api/insights');
  }

  async getAnomalies() {
    return this.request<{
      anomalies: Anomaly[];
      total: number;
      refundAdjustedCount?: number;
      methodology?: string;
    }>('/api/anomalies');
  }

  async updateAnomalyAction(
    id: string,
    status:
      | 'CONFIRMED_NORMAL'
      | 'DISMISSED'
      | 'CONFIRMED_SUSPICIOUS'
      | 'REPORTED'
      | 'CORRECTED_CATEGORY'
      | string,
    options?: { correctedCategory?: TransactionCategory; notes?: string }
  ) {
    return this.request<{
      message: string;
      status: string;
      feedbackId: string;
      transactionId: string;
      updatedTransaction?: Transaction;
    }>(`/api/anomalies/${encodeURIComponent(id)}/action`, {
      method: 'POST',
      body: JSON.stringify({
        status,
        ...(options?.correctedCategory ? { correctedCategory: options.correctedCategory } : {}),
        ...(options?.notes ? { notes: options.notes } : {}),
      }),
    });
  }

  async getForecast(horizon: '7D' | '30D' | '90D' = '30D'): Promise<MultiHorizonSpendingForecast> {
    return this.request<MultiHorizonSpendingForecast>(`/api/forecast?horizon=${horizon}`);
  }

  async simulateWhatIf(data: {
    scenarioName?: string;
    amount: number;
    category: string;
    isRecurring?: boolean;
  }): Promise<WhatIfSimulationResult> {
    return this.request<WhatIfSimulationResult>('/api/what-if/simulate', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getBudgetRecommendations(): Promise<{ recommendations: BudgetRecommendation[] }> {
    return this.request<{ recommendations: BudgetRecommendation[] }>(
      '/api/ai/budget-recommendations'
    );
  }

  async getGoalRecommendations(): Promise<{ recommendations: GoalRecommendation[] }> {
    return this.request<{ recommendations: GoalRecommendation[] }>('/api/ai/goal-recommendations');
  }

  async getAiTestSuite(): Promise<{
    tests: AiTestCaseItem[];
    summary: { total: number; passed: number; failed: number; executionTimestamp: string };
  }> {
    return this.request<{
      tests: AiTestCaseItem[];
      summary: { total: number; passed: number; failed: number; executionTimestamp: string };
    }>('/api/ai/test-suite');
  }

  async getRecurring(): Promise<RecurringTelemetry> {
    return this.request<RecurringTelemetry>('/api/recurring');
  }

  async getAiStatus() {
    return this.request<{
      externalProviderConfigured: boolean;
      externalProviderName: string;
      aiPersonalizationConsent: boolean;
      dataSharingConsent: boolean;
      learnedRulesCount: number;
      localDeterministicEngineAvailable: boolean;
    }>('/api/ai/status');
  }

  async sendChatMessage(message: string, useExternalAi: boolean = false) {
    return this.request<{
      reply: string;
      citations: string[];
      source: 'GEMINI_SERVER_AI' | 'LOCAL_GROUNDED_ENGINE' | 'GUARDRAIL_REFUSAL';
      engineMode: 'DETERMINISTIC_LOCAL' | 'GEMINI_ENHANCED' | 'GUARDRAIL_BLOCKED';
      providerStatus: string;
      fallbackReason?: string;
      privacyMinimized: boolean;
      externalDataSentSummary: string;
      uncertaintyLevel: 'LOW' | 'MEDIUM' | 'HIGH';
      uncertaintyReasons: string[];
      structuredMetrics: Array<{ label: string; value: string; numericValue?: number }>;
      sourceReferences: Array<{
        type:
          | 'ACCOUNT'
          | 'TRANSACTION'
          | 'BUDGET'
          | 'GOAL'
          | 'BILL'
          | 'SUBSCRIPTION'
          | 'LOAN'
          | 'ANOMALY';
        id?: string;
        label: string;
        amount?: number;
        date?: string;
      }>;
      proposedAction?: {
        id: string;
        userId: string;
        actionType: 'CREATE_TRANSACTION' | 'UPDATE_TRANSACTION_CATEGORY';
        status: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';
        summary: string;
        payload: Record<string, unknown>;
        createdAt: string;
        expiresAt: string;
      };
      disclaimer: string;
    }>('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ message, useExternalAi }),
    });
  }

  async confirmChatAction(proposalId: string, confirmed: boolean) {
    return this.request<{
      executed: boolean;
      status: 'CONFIRMED' | 'CANCELLED';
      proposalId: string;
      transaction?: Transaction;
      feedbackRule?: {
        id: string;
        description: string;
        userCategory: TransactionCategory;
        timestamp: string;
      };
      message: string;
    }>('/api/chat/confirm-action', {
      method: 'POST',
      body: JSON.stringify({ proposalId, confirmed }),
    });
  }

  async previewTransactionCategory(
    description: string,
    amount: number,
    type: 'INCOME' | 'EXPENSE'
  ) {
    return this.request<{
      cleanDescription: string;
      extractedMerchant: string;
      predictedCategory: TransactionCategory;
      subcategory: string;
      confidence: number;
      isUncertain: boolean;
      learnedFromUserFeedback: boolean;
      feedbackMatchId?: string;
      alternativeCategories: Array<{ category: TransactionCategory; confidence: number }>;
      reasons: string[];
      explanation: string;
    }>('/api/transactions/categorize-preview', {
      method: 'POST',
      body: JSON.stringify({ description, amount, type }),
    });
  }

  async getCategoryFeedbackRules() {
    return this.request<{
      rules: Array<{
        id: string;
        userId: string;
        description: string;
        originalPrediction?: TransactionCategory;
        userCategory: TransactionCategory;
        timestamp: string;
      }>;
      total: number;
    }>('/api/ai/feedback/category');
  }

  async saveCategoryFeedbackRule(
    description: string,
    userCategory: TransactionCategory,
    originalPrediction?: TransactionCategory
  ) {
    return this.request<{
      success: boolean;
      rule: {
        id: string;
        userId: string;
        description: string;
        originalPrediction?: TransactionCategory;
        userCategory: TransactionCategory;
        timestamp: string;
      };
      message: string;
    }>('/api/ai/feedback/category', {
      method: 'POST',
      body: JSON.stringify({ description, userCategory, originalPrediction }),
    });
  }

  async deleteCategoryFeedbackRule(id: string) {
    return this.request<{ success: boolean; deletedId: string }>(
      `/api/ai/feedback/category/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
  }

  async getBlockchainAudit() {
    return this.request<{
      telemetry: any;
      records: BlockchainRecord[];
      blocks: BlockchainBlock[];
      checkpoints?: import('../types').LedgerCheckpoint[];
    }>('/api/blockchain/audit');
  }

  async getBlockchainBlocks(page: number = 1, limit: number = 30) {
    return this.request<{
      blocks: BlockchainBlock[];
      pagination: { page: number; limit: number; totalCount: number; totalPages: number };
    }>(`/api/blockchain/blocks?page=${page}&limit=${limit}`);
  }

  async getBlockchainStatus(): Promise<{
    blockHeight: number;
    channelId: string;
    ledgerType?: string;
    consensus: string;
    activeNodes: number;
    isDistributedNetwork?: boolean;
    totalRecordsAnchored: number;
    lastBlockHash: string;
    trustAssumptions?: string[];
  }> {
    return this.request('/api/blockchain/status');
  }

  async auditBlockchain(): Promise<{
    isValid: boolean;
    blockCount: number;
    totalRecordsAudited?: number;
    genesisBlockValid?: boolean;
    failedBlocks?: number[];
    violations?: string[];
    source?: 'DATABASE' | 'IN_MEMORY';
    auditedAt?: string;
    auditDetails: string[];
  }> {
    return this.request('/api/blockchain/verify-chain', { method: 'POST' });
  }

  async getBlockchainRecordHistory(recordId: string) {
    return this.request<{
      recordId: string;
      revisionCount: number;
      history: BlockchainRecord[];
    }>(`/api/blockchain/record-history/${encodeURIComponent(recordId)}`);
  }

  async createLedgerCheckpoint(externalReference?: string) {
    return this.request<{
      checkpoint: import('../types').LedgerCheckpoint;
      trustNote: string;
    }>('/api/blockchain/checkpoint', {
      method: 'POST',
      body: JSON.stringify(externalReference ? { externalReference } : {}),
    });
  }

  async getLedgerCheckpoints() {
    return this.request<{ checkpoints: import('../types').LedgerCheckpoint[] }>(
      '/api/blockchain/checkpoints'
    );
  }

  async runTamperSandbox(
    scenario: 'MODIFIED_AMOUNT' | 'MISSING_BLOCK' | 'REORDERED_RECORDS' | 'INVALID_HASH'
  ): Promise<import('../types').TamperSandboxResult> {
    return this.request<import('../types').TamperSandboxResult>('/api/blockchain/tamper-sandbox', {
      method: 'POST',
      body: JSON.stringify({ scenario }),
    });
  }

  async simulateTamper() {
    return this.request<{
      message: string;
      tamperedTransactionId: string;
      isolatedSandbox?: boolean;
      realUserDataModified?: boolean;
      sandboxResult?: import('../types').TamperSandboxResult;
    }>('/api/demo/simulate-tamper', {
      method: 'POST',
    });
  }

  async resetTamper() {
    return this.request<{ message: string; isolatedSandbox?: boolean }>('/api/demo/reset-tamper', {
      method: 'POST',
    });
  }

  async verifyTransaction(transactionId: string): Promise<VerificationResult> {
    return this.request<VerificationResult>('/api/blockchain/verify', {
      method: 'POST',
      body: JSON.stringify({ transactionId }),
    });
  }

  async getPrivacy() {
    return this.request<{ privacySettings: any; retentionPolicy?: any }>('/api/privacy');
  }

  async updatePrivacy(data: any) {
    return this.request<{ message: string; privacySettings: any }>('/api/privacy', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async withdrawConsent(scopes: string[] = ['all']) {
    return this.request<{ message: string; privacySettings: any }>(
      '/api/privacy/consent/withdraw',
      {
        method: 'POST',
        body: JSON.stringify({ scopes }),
      }
    );
  }

  async getRetentionPolicy() {
    return this.request<{
      retentionPolicy: { retentionDays: number; minDays: number; maxDays: number };
    }>('/api/privacy/retention');
  }

  async updateRetentionPolicy(retentionDays: number) {
    return this.request<{ message: string; retentionPolicy: { retentionDays: number } }>(
      '/api/privacy/retention',
      {
        method: 'PATCH',
        body: JSON.stringify({ retentionDays }),
      }
    );
  }

  async runRetentionPurge() {
    return this.request<{ message: string; report: any }>('/api/privacy/retention/purge', {
      method: 'POST',
    });
  }

  async requestExportTicket() {
    return this.request<{
      ticket: string;
      expiresAt: string;
      expiresInSeconds: number;
      downloadUrl: string;
    }>('/api/privacy/export-ticket', { method: 'POST' });
  }

  async getSecurity() {
    return this.request<{
      mfaEnabled: boolean;
      sessionTimeoutMinutes: number;
      activeSessionsCount: number;
      accountSecurity?: any;
    }>('/api/security/overview');
  }

  async getSecurityOverview() {
    return this.getSecurity();
  }

  async getSecurityLogs(): Promise<{ logs: any[] }> {
    return this.request<{ logs: any[] }>('/api/security/logs');
  }

  async resetDemoData() {
    return this.request<{ message: string }>('/api/demo/reset', { method: 'POST' });
  }

  async scanReceipt(data: { imageBase64?: string; text?: string; mimeType?: string }) {
    return this.request<any>('/api/receipt/scan', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async parseVoice(transcript: string) {
    return this.request<any>('/api/voice/parse', {
      method: 'POST',
      body: JSON.stringify({ transcript }),
    });
  }

  async getCashFlowForecast() {
    return this.request<import('../types').AuthoritativeCashFlowResult>('/api/cashflow/forecast');
  }

  async getAnalyticsSummary() {
    return this.request<import('../types').AuthoritativeAnalyticsSummary>('/api/analytics/summary');
  }

  async createRecurring(data: any) {
    return this.request<{ message: string; subscription: any }>('/api/recurring', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateRecurringAction(id: string, status: string) {
    return this.request<{ message: string; subscription: any }>(`/api/recurring/${id}/action`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
  }

  async getModelMetrics() {
    return this.request<import('../types').HonestEvaluationReport>('/api/ai/model-metrics');
  }

  async getSessions() {
    return this.request<{ sessions: any[] }>('/api/security/sessions');
  }

  async revokeSession(id: string) {
    return this.request<{ message: string }>(`/api/security/sessions/${id}`, { method: 'DELETE' });
  }

  async updateSessionTimeout(timeoutMinutes: number) {
    return this.request<{ message: string; timeoutMinutes: number }>(
      '/api/security/session-timeout',
      {
        method: 'PATCH',
        body: JSON.stringify({ timeoutMinutes }),
      }
    );
  }

  async setupMfa() {
    return this.request<{
      secret: string;
      otpAuthUrl: string;
      recoveryCodes: string[];
      qrCodeUri: string;
    }>('/api/security/mfa/setup', { method: 'POST' });
  }

  async verifyMfa(code: string) {
    return this.request<{ success: boolean; mfaEnabled: boolean; message: string }>(
      '/api/security/mfa/verify',
      {
        method: 'POST',
        body: JSON.stringify({ code }),
      }
    );
  }

  async disableMfa(password: string, mfaCode?: string) {
    return this.request<{ success: boolean; mfaEnabled: boolean; message: string }>(
      '/api/security/mfa/disable',
      {
        method: 'POST',
        body: JSON.stringify({ password, mfaCode }),
      }
    );
  }

  async regenerateRecoveryCodes(password: string, mfaCode: string) {
    return this.request<{ recoveryCodes: string[]; message: string }>(
      '/api/security/mfa/recovery-codes/regenerate',
      {
        method: 'POST',
        body: JSON.stringify({ password, mfaCode }),
      }
    );
  }

  async exportBackup() {
    return this.request<{
      backupContainer: any;
      checksum: string;
      createdAt: string;
      message: string;
    }>('/api/security/backup/export', { method: 'POST' });
  }

  async validateBackup(backupContainer: any) {
    return this.request<{
      isValid: boolean;
      message?: string;
      error?: string;
      expectedChecksum?: string;
      computedChecksum?: string;
      metadata?: any;
    }>('/api/security/backup/validate', {
      method: 'POST',
      body: JSON.stringify({ backupContainer }),
    });
  }

  async restoreBackup(backupContainer: any, confirmOverwrite: boolean = true) {
    return this.request<{ message: string; restoredTransactionsCount: number }>(
      '/api/security/backup/restore',
      {
        method: 'POST',
        body: JSON.stringify({ backupContainer, confirmOverwrite }),
      }
    );
  }

  async verifyBlock(blockNumber: number) {
    return this.request<{
      isValid: boolean;
      blockNumber: number;
      merkleRoot: string;
      recalculatedMerkleRoot: string;
      previousHash: string;
      expectedPreviousHash: string;
      transactionCount: number;
      recordsVerified: number;
      recordsFailed: number;
      details?: string[];
    }>(`/api/blockchain/verify-block/${blockNumber}`);
  }

  async getMonthlyReport(month?: string, filters?: { accountId?: string; category?: string }) {
    const q = new URLSearchParams();
    if (month) q.set('month', month);
    if (filters?.accountId) q.set('accountId', filters.accountId);
    if (filters?.category) q.set('category', filters.category);
    const qs = q.toString();
    return this.request<any>(`/api/reports/monthly${qs ? `?${qs}` : ''}`);
  }

  async getAnnualReport(year?: string, accountId?: string) {
    const q = new URLSearchParams();
    if (year) q.set('year', year);
    if (accountId) q.set('accountId', accountId);
    const qs = q.toString();
    return this.request<any>(`/api/reports/annual${qs ? `?${qs}` : ''}`);
  }

  async getSpendingReport(params: {
    startDate: string;
    endDate: string;
    accountId?: string;
    category?: string;
  }) {
    const q = new URLSearchParams();
    q.set('startDate', params.startDate);
    q.set('endDate', params.endDate);
    if (params.accountId) q.set('accountId', params.accountId);
    if (params.category) q.set('category', params.category);
    return this.request<any>(`/api/reports/spending?${q.toString()}`);
  }

  async getNetWorthReport() {
    return this.request<any>('/api/reports/net-worth');
  }

  async getBudgetReport(month?: string) {
    const qs = month ? `?month=${encodeURIComponent(month)}` : '';
    return this.request<any>(`/api/reports/budget${qs}`);
  }

  async requestReportExportTicket(
    reportType: 'monthly' | 'annual' | 'spending' | 'net-worth' | 'budget'
  ) {
    return this.request<{
      ticket: string;
      reportType: string;
      expiresAt: string;
      expiresInSeconds: number;
    }>('/api/reports/export-ticket', {
      method: 'POST',
      body: JSON.stringify({ reportType }),
    });
  }

  async downloadReportCsv(
    reportType: 'monthly' | 'annual' | 'spending' | 'net-worth' | 'budget',
    params?: Record<string, string | undefined>
  ): Promise<{ csv: string; fileName: string }> {
    const { ticket } = await this.requestReportExportTicket(reportType);
    const q = new URLSearchParams({ type: reportType, ticket });
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v) q.set(k, v);
      }
    }
    const res = await fetch(`/api/reports/export/csv?${q.toString()}`, {
      method: 'GET',
      credentials: 'include',
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `CSV export failed (${res.status})`);
    }
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="([^"]+)"/);
    const fileName = match ? match[1] : `cipherledger-${reportType}-report.csv`;
    const csv = await res.text();
    return { csv, fileName };
  }

  async exportUserData() {
    return this.request<any>('/api/export/data');
  }

  async getAccounts(includeArchived = true) {
    return this.request<{
      accounts: any[];
      totalAssets: number;
      totalAccountLiabilities?: number;
      totalLoanLiabilities?: number;
      totalLiabilities: number;
      netLiquidBalance: number;
      totalNetWorth?: number;
      availableBalance?: number;
      accountCount: number;
      activeAccountCount?: number;
      archivedAccountCount?: number;
      accountsByCurrency?: {
        currency: string;
        accountCount: number;
        assets: number;
        liabilities: number;
        netBalance: number;
        availableBalance: number;
      }[];
      hasMultipleCurrencies?: boolean;
      liveBankConnectivity?: boolean;
    }>(`/api/accounts?includeArchived=${includeArchived ? 'true' : 'false'}`);
  }

  async createAccount(data: any, idempotencyKey?: string) {
    return this.request<{ message: string; account: any }>('/api/accounts', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async updateAccount(id: string, data: any) {
    return this.request<{ message: string; account: any }>(`/api/accounts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async updateAccountStatus(id: string, status: string) {
    return this.request<{ message: string; account: any }>(`/api/accounts/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  }

  async archiveAccount(id: string) {
    return this.request<{ message: string; account: any }>(`/api/accounts/${id}/archive`, {
      method: 'POST',
    });
  }

  async unarchiveAccount(id: string) {
    return this.request<{ message: string; account: any }>(`/api/accounts/${id}/unarchive`, {
      method: 'POST',
    });
  }

  async getAccountHistory(id: string) {
    return this.request<{
      account: any;
      reconciliation: {
        accountId: string;
        currency: string;
        openingBalance: number;
        expectedBalance: number;
        storedBalance: number;
        discrepancy: number;
        isReconciled: boolean;
        expectedAvailableBalance: number;
        storedAvailableBalance: number;
        transactionCount: number;
        totalInflows: number;
        totalOutflows: number;
        history: {
          date: string;
          label: string;
          delta: number;
          balance: number;
          type: string;
          transactionId?: string;
          category?: string;
        }[];
      };
      history: any[];
      transactions: any[];
      count: number;
    }>(`/api/accounts/${id}/history`);
  }

  async reconcileAccount(
    id: string,
    data: { targetStatementBalance?: number; note?: string } = {},
    idempotencyKey?: string
  ) {
    return this.request<{
      message: string;
      account: any;
      previousBalance: number;
      reconciledBalance: number;
      discrepancyCorrected: number;
      adjustmentTransaction: any | null;
      reconciliation: any;
    }>(`/api/accounts/${id}/reconcile`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async deleteAccount(id: string, force = false) {
    return this.request<{ message: string }>(`/api/accounts/${id}${force ? '?force=true' : ''}`, {
      method: 'DELETE',
    });
  }

  async getAccountTransactions(id: string) {
    return this.request<{
      transactions: any[];
      count: number;
      reconciliation?: any;
      history?: any[];
    }>(`/api/accounts/${id}/transactions`);
  }

  async getSandboxProviders() {
    return this.request<{ disclaimer: string; providers: any[] }>('/api/sandbox/providers');
  }

  async connectSandbox(providerId: string) {
    return this.request<any>('/api/sandbox/connect', {
      method: 'POST',
      body: JSON.stringify({ providerId }),
    });
  }

  async syncSandbox(providerId: string) {
    return this.request<any>(`/api/sandbox/sync/${providerId}`);
  }

  async importSandboxTransactions(data: {
    accountId?: string;
    accountName?: string;
    transactions: any[];
  }) {
    return this.request<{
      message: string;
      importedCount: number;
      transactions: any[];
      isSyntheticDemo: boolean;
    }>('/api/sandbox/import', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async previewCSV(data: {
    csvContent?: string;
    fileBase64?: string;
    fileName?: string;
    accountId?: string;
    customMapping?: Record<string, string | undefined>;
    dateFormat?: 'AUTO' | 'YMD' | 'MDY' | 'DMY';
  }) {
    return this.request<any>('/api/import/csv-preview', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async confirmCSVImport(
    data: {
      accountId?: string;
      fileName?: string;
      fileHash?: string;
      detectedCurrency?: string | null;
      totalRows?: number;
      skippedCount?: number;
      skipDuplicates?: boolean;
      rows: any[];
    },
    idempotencyKey?: string
  ) {
    return this.request<{
      message: string;
      batch: any;
      importedCount: number;
      skippedCount: number;
      failedCount: number;
      failedRows?: any[];
      transactions: any[];
      updatedAccountBalance?: number;
    }>('/api/import/csv-confirm', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async getImportBatches() {
    return this.request<{ batches: any[] }>('/api/import/batches');
  }

  async rollbackImportBatch(batchId: string, idempotencyKey?: string) {
    return this.request<{
      message: string;
      batch: any;
      deletedCount: number;
      accountId?: string;
      updatedAccountBalance?: number;
    }>(`/api/import/batches/${batchId}/rollback`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
  }

  async downloadImportBatchCsv(batchId: string, mode: 'transactions' | 'errors' = 'transactions') {
    const res = await fetch(
      `/api/import/batches/${encodeURIComponent(batchId)}/export-csv?mode=${mode}`,
      {
        credentials: 'include',
        headers: { 'X-Auth-Mode': 'cookie' },
      }
    );
    if (!res.ok) {
      let errMsg = 'Failed to export batch CSV';
      try {
        const err = await res.json();
        if (err.error) errMsg = err.error;
      } catch {}
      throw new Error(errMsg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cipherledger-${batchId}-${mode}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  async getReceipts() {
    return this.request<{
      receipts: any[];
      summary: {
        totalReceipts: number;
        needsReviewCount: number;
        linkedCount: number;
        unlinkedCount: number;
      };
    }>('/api/receipts');
  }

  async uploadReceipt(data: {
    imageBase64?: string;
    text?: string;
    mimeType?: string;
    manualMerchant?: string;
    manualAmount?: number;
    manualTax?: number;
    manualDate?: string;
    manualCurrency?: string;
    manualCategory?: string;
    extractedMerchant?: string;
    extractedDate?: string;
    extractedAmount?: number;
    extractedTax?: number;
    extractedCurrency?: string;
    extractedCategory?: string;
    extractedPaymentMethod?: string;
    extractedConfidence?: number;
    extractedItems?: any[];
  }) {
    return this.request<{
      message: string;
      receipt: any;
      needsReview: boolean;
      warnings?: string[];
    }>('/api/receipts', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getReceiptDownloadToken(id: string) {
    return this.request<{
      receiptId: string;
      fileId: string;
      mimeType: string;
      sizeBytes: number;
      token: string;
      expiresAt: number;
      expiresInSeconds: number;
      downloadUrl: string;
    }>(`/api/receipts/${id}/download-token`, {
      method: 'POST',
    });
  }

  async getReceipt(id: string) {
    return this.request<{ receipt: any; linkedTransaction?: any }>(`/api/receipts/${id}`);
  }

  async updateReceipt(id: string, data: any) {
    return this.request<{ message: string; receipt: any }>(`/api/receipts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async linkReceipt(
    id: string,
    data: {
      transactionId?: string;
      createNewTransaction?: boolean;
      accountId?: string;
      paymentMethod?: string;
      confirmedReview?: boolean;
    },
    idempotencyKey?: string
  ) {
    return this.request<{
      message: string;
      receipt: any;
      transaction?: any;
      updatedAccountBalance?: number;
    }>(`/api/receipts/${id}/link`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async unlinkReceipt(id: string) {
    return this.request<{ message: string; receipt: any }>(`/api/receipts/${id}/unlink`, {
      method: 'POST',
    });
  }

  async reprocessReceipt(id: string) {
    return this.request<{ message: string; receipt: any }>(`/api/receipts/${id}/reprocess`, {
      method: 'POST',
    });
  }

  async deleteReceipt(id: string) {
    return this.request<{ message: string }>(`/api/receipts/${id}`, {
      method: 'DELETE',
    });
  }

  async getBills(timeZone?: string) {
    const qs = timeZone ? `?tz=${encodeURIComponent(timeZone)}` : '';
    return this.request<{
      bills: any[];
      occurrences?: any[];
      occurrenceSummary?: {
        plannedObligationsTotal: number;
        overdueOrMissedTotal: number;
        settledTransactionsTotal: number;
        plannedCount: number;
        reminderCount: number;
        overdueCount: number;
        missedCount: number;
        settledCount: number;
        accountingSeparationNote: string;
      };
      summary: {
        totalBills: number;
        upcomingAmount: number;
        paidAmount?: number;
        overdueCount: number;
        dueSoonCount: number;
        paidCount: number;
      };
    }>(`/api/bills${qs}`);
  }

  async runRecurringScheduler(data: { timeZone?: string; horizonDays?: number } = {}) {
    return this.request<{
      message: string;
      timeZone: string;
      createdCount: number;
      totalOccurrences: number;
      occurrences: any[];
      summary: any;
    }>('/api/bills/run-scheduler', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async skipRecurringOccurrence(occId: string) {
    return this.request<{ message: string; id: string; status: string }>(
      `/api/bills/occurrences/${occId}/skip`,
      { method: 'PATCH' }
    );
  }

  async createBill(data: any, idempotencyKey?: string) {
    return this.request<{ message: string; bill: any }>('/api/bills', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async updateBill(id: string, data: any) {
    return this.request<{ message: string; bill: any }>(`/api/bills/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async payBill(
    id: string,
    data: {
      recordTransaction?: boolean;
      accountId?: string;
      paymentMethod?: string;
      paymentDate?: string;
    } = {},
    idempotencyKey?: string
  ) {
    return this.request<{
      message: string;
      bill: any;
      transaction?: any;
      transactionId?: string;
      nextScheduledDate?: string | null;
    }>(`/api/bills/${id}/pay`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async deleteBill(id: string) {
    return this.request<{ message: string }>(`/api/bills/${id}`, {
      method: 'DELETE',
    });
  }

  async getSubscriptions(timeZone?: string) {
    const qs = timeZone ? `?tz=${encodeURIComponent(timeZone)}` : '';
    return this.request<{
      subscriptions: any[];
      occurrences?: any[];
      occurrenceSummary?: any;
      upcomingRenewals14d?: Array<{
        subscriptionId: string;
        name: string;
        amount: number;
        nextBillingDate: string;
        daysUntil: number;
      }>;
      summary: {
        totalSubscriptions: number;
        activeCount: number;
        pausedCount: number;
        cancelledCount: number;
        totalMonthlyBurn: number;
        totalAnnualBurn: number;
        upcomingRenewalsCount?: number;
        duplicateFlags: string[];
        priceChangeAlertsCount: number;
      };
    }>(`/api/subscriptions${qs}`);
  }

  async createSubscription(data: any, idempotencyKey?: string) {
    return this.request<{ message: string; subscription: any }>('/api/subscriptions', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async renewSubscription(
    id: string,
    data: {
      accountId?: string;
      paymentMethod?: string;
      recordTransaction?: boolean;
      renewalDate?: string;
    } = {},
    idempotencyKey?: string
  ) {
    return this.request<{
      message: string;
      subscription: any;
      transaction?: any;
      transactionId?: string;
      nextRenewalDate: string;
      updatedAccountBalance?: number;
    }>(`/api/subscriptions/${id}/renew`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async updateSubscription(id: string, data: any) {
    return this.request<{ message: string; subscription: any }>(`/api/subscriptions/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async updateSubscriptionStatus(id: string, status: string) {
    return this.request<{ message: string; subscription: any }>(`/api/subscriptions/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  }

  async deleteSubscription(id: string) {
    return this.request<{ message: string }>(`/api/subscriptions/${id}`, {
      method: 'DELETE',
    });
  }

  async getLoans() {
    return this.request<{
      loans: any[];
      summary: {
        totalPrincipal: number;
        totalOutstanding: number;
        totalMonthlyEmi: number;
        weightedInterestRate: number;
        activeLoansCount: number;
        closedLoansCount?: number;
        debtToIncomeRatio: number | null;
        estimatedMonthlyIncome?: number | null;
        lenderDisclaimer?: string;
        roundingPolicy?: string;
      };
    }>('/api/loans');
  }

  async getLoanAmortization(id: string, opts?: { extraLumpSum?: number; extraMonthly?: number }) {
    const params = new URLSearchParams();
    if (opts?.extraLumpSum && opts.extraLumpSum > 0) {
      params.set('extraLumpSum', String(opts.extraLumpSum));
    }
    if (opts?.extraMonthly && opts.extraMonthly > 0) {
      params.set('extraMonthly', String(opts.extraMonthly));
    }
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request<{
      loan: any;
      amortization: any;
    }>(`/api/loans/${id}/amortization${qs}`);
  }

  async simulateLoanPrepayment(
    id: string,
    data: { extraLumpSum?: number; extraMonthlyPayment?: number }
  ) {
    return this.request<{
      loan: any;
      simulation: any;
      acceleratedSchedule: any;
    }>(`/api/loans/${id}/prepayment-preview`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async createLoan(data: any, idempotencyKey?: string) {
    return this.request<{ message: string; loan: any }>('/api/loans', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async updateLoan(id: string, data: any) {
    return this.request<{ message: string; loan: any }>(`/api/loans/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async recordLoanPayment(
    id: string,
    data: {
      paymentAmount?: number;
      accountId?: string;
      paymentMethod?: string;
      paymentMode?: 'PRINCIPAL_REDUCTION' | 'AMORTIZED_INSTALLMENT';
      notes?: string;
    },
    idempotencyKey?: string
  ) {
    return this.request<{
      message: string;
      loan: any;
      transaction?: any;
      allocation?: {
        paymentAmount: number;
        interestComponent: number;
        principalComponent: number;
        newOutstandingBalance: number;
        paymentMode: 'PRINCIPAL_REDUCTION' | 'AMORTIZED_INSTALLMENT';
        isPartialPayment: boolean;
        isFullPayoff: boolean;
      };
      updatedAccountBalance?: number;
    }>(`/api/loans/${id}/payment`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  }

  async deleteLoan(id: string) {
    return this.request<{ message: string }>(`/api/loans/${id}`, {
      method: 'DELETE',
    });
  }

  async downloadCalendarIcs(options?: { month?: string; tz?: string }): Promise<void> {
    const params = new URLSearchParams();
    if (options?.month) params.set('month', options.month);
    if (options?.tz) params.set('tz', options.tz);
    const qs = params.toString();
    const res = await fetch(`/api/calendar/export-ics${qs ? `?${qs}` : ''}`, {
      credentials: 'include',
      headers: {
        'X-Auth-Mode': 'cookie',
      },
    });
    if (!res.ok) {
      let errMessage = 'Failed to export calendar';
      try {
        const err = await res.json();
        if (err.error) errMessage = err.error;
      } catch {}
      throw new Error(errMessage);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const suffix = options?.month || new Date().toISOString().split('T')[0];
    a.download = `cipherledger-calendar-${suffix}.ics`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async getKycStatus() {
    return this.request<{ status: string; kyc: any; message?: string }>('/api/kyc/status');
  }

  async submitKyc(data: {
    fullName: string;
    dateOfBirth?: string;
    address?: string;
    country?: string;
    documentType: string;
    documentNumber: string;
    documentImageUri?: string;
    ocrExtractedData?: any;
  }) {
    return this.request<{ message: string; status: string; kyc: any }>('/api/kyc/submit', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async reviewKyc(data: {
    decision: 'APPROVE' | 'REJECT';
    reviewerNotes?: string;
    rejectionReason?: string;
  }) {
    return this.request<{ message: string; status: string; kyc: any }>('/api/kyc/review', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async resetKyc() {
    return this.request<{ message: string; status: string }>('/api/kyc/reset', {
      method: 'POST',
    });
  }

  async getHealth() {
    return this.request<{
      status: string;
      environment: string;
      database: string;
      timestamp: string;
    }>('/api/health');
  }

  async getExchangeRates(base: string = 'USD', forceRefresh: boolean = false) {
    const params = new URLSearchParams({ base });
    if (forceRefresh) params.set('forceRefresh', 'true');
    return this.request<{
      base: string;
      rates: Record<string, number>;
      timestamp: string;
      fetchedAt: string;
      expiresAt: string;
      source: 'LIVE' | 'PERSISTED_CACHE' | 'STALE_CACHE' | 'IDENTITY';
      isStale: boolean;
      staleAgeSeconds: number;
      staleWarning?: string;
      provider: string;
      providerUrl: string;
      attribution: string;
      supportedCurrencies?: Array<{
        code: string;
        symbol: string;
        name: string;
        decimals: number;
        locale: string;
      }>;
    }>(`/api/exchange-rates?${params.toString()}`);
  }

  async convertCurrency(amount: number, from: string, to: string, forceRefresh: boolean = false) {
    return this.request<{
      from: string;
      to: string;
      amount: number;
      convertedAmount: number;
      rate: number;
      inverseRate: number;
      decimals: number;
      timestamp: string;
      fetchedAt: string;
      expiresAt: string;
      source: 'LIVE' | 'PERSISTED_CACHE' | 'STALE_CACHE' | 'IDENTITY';
      isStale: boolean;
      staleAgeSeconds: number;
      staleWarning?: string;
      provider: string;
      providerUrl: string;
      attribution: string;
      formattedResult: string;
    }>('/api/currency/convert', {
      method: 'POST',
      body: JSON.stringify({ amount, from, to, forceRefresh }),
    });
  }
}

export const api = new ApiClient();
