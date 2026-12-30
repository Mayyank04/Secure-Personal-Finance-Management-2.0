import {
  User,
  UserProfile,
  FinancialAccount,
  Transaction,
  Budget,
  GoalContributionRecord,
  RecurringOccurrence,
  RecurringOccurrenceSourceType,
  RecurringOccurrenceStatus,
  SavingsGoal,
  Bill,
  Subscription,
  Loan,
  LoanStatus,
  ReceiptRecord,
  NotificationItem,
  NotificationPreferences,
  AuditEvent,
  UserSession,
  KycRecord,
  ImportBatchRecord,
  ExchangeRateRecord,
  CategoryFeedbackRecord,
  AnomalyFeedbackRecord,
  AiActionProposal,
  AiActionProposalStatus,
  BlockchainBlock,
  BlockchainRecord,
  LedgerCheckpoint,
} from '../types.js';

export interface TransactionQueryFilters {
  search?: string;
  category?: string;
  type?: string;
  paymentMethod?: string;
  accountId?: string;
  startDate?: string;
  endDate?: string;
  minAmount?: number;
  maxAmount?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  page: number;
  limit: number;
}

export type IdempotencyClaimResult =
  | { status: 'CLAIMED' }
  | { status: 'REPLAY'; statusCode: number; responseBody: string }
  | { status: 'CONFLICT_MISMATCH' }
  | { status: 'IN_PROGRESS' };

export interface IDatabaseAdapter {
  readonly provider: 'postgresql' | 'sqlite';
  init(): Promise<void>;
  close(): Promise<void>;
  isInitialized(): boolean;
  healthCheck(): Promise<{
    status: 'ok' | 'error';
    provider: 'postgresql' | 'sqlite';
    connected: boolean;
    migrationVersion?: string;
    error?: string;
  }>;

  query<T = any>(sql: string, params?: any[]): Promise<T[]>;
  execute(sql: string, params?: any[]): Promise<number>;

  withTransaction<T>(callback: (client: IDatabaseAdapter) => Promise<T>): Promise<T>;
  withTenantContext<T>(
    userId: string,
    callback: (client: IDatabaseAdapter) => Promise<T>
  ): Promise<T>;

  getAccountForUser(accountId: string, userId: string): Promise<FinancialAccount | null>;
  getAccountsForUser(userId: string): Promise<FinancialAccount[]>;
  getTransactionForUser(transactionId: string, userId: string): Promise<Transaction | null>;
  queryTransactionsPaginated(
    userId: string,
    filters: TransactionQueryFilters
  ): Promise<{ transactions: Transaction[]; totalCount: number }>;
  getBudgetForUser(budgetId: string, userId: string): Promise<Budget | null>;
  getBillForUser(billId: string, userId: string): Promise<Bill | null>;
  getGoalForUser(goalId: string, userId: string): Promise<SavingsGoal | null>;
  getGoalContributionsForUser(goalId: string, userId: string): Promise<GoalContributionRecord[]>;
  getLoanForUser(loanId: string, userId: string): Promise<Loan | null>;
  getLoansForUser(userId: string): Promise<Loan[]>;
  getSubscriptionForUser(subscriptionId: string, userId: string): Promise<Subscription | null>;
  getRecurringOccurrencesForUser(userId: string): Promise<RecurringOccurrence[]>;
  upsertRecurringOccurrenceIdempotent(
    occ: RecurringOccurrence
  ): Promise<{ inserted: boolean; occurrence: RecurringOccurrence }>;
  updateRecurringOccurrenceStatus(
    id: string,
    userId: string,
    status: RecurringOccurrenceStatus,
    linkedTransactionId?: string,
    settledAt?: string
  ): Promise<boolean>;
  cancelPlannedOccurrencesForSource(
    userId: string,
    sourceType: RecurringOccurrenceSourceType,
    sourceId: string
  ): Promise<number>;
  getReceiptForUser(receiptId: string, userId: string): Promise<ReceiptRecord | null>;
  getReceiptsForUser(userId: string): Promise<ReceiptRecord[]>;
  getNotificationsForUser(userId: string): Promise<NotificationItem[]>;
  getKycRecordForUser(userId: string): Promise<KycRecord | null>;

  saveAccount(account: FinancialAccount): Promise<void>;
  updateAccount(account: Partial<FinancialAccount> & { id: string; userId: string }): Promise<void>;
  getAccountTransactionsCount(accountId: string, userId: string): Promise<number>;
  deleteAccountAtomic(
    accountId: string,
    userId: string,
    force: boolean
  ): Promise<{ success: boolean; deletedTransactionsCount: number }>;

  saveBudget(budget: Budget): Promise<void>;
  updateBudget(budget: Partial<Budget> & { id: string; userId: string }): Promise<void>;

  saveGoal(goal: SavingsGoal): Promise<void>;
  updateGoal(goal: Partial<SavingsGoal> & { id: string; userId: string }): Promise<void>;

  saveBill(bill: Bill): Promise<void>;
  updateBill(bill: Partial<Bill> & { id: string; userId: string }): Promise<void>;

  saveSubscription(subscription: Subscription): Promise<void>;
  updateSubscription(
    subscription: Partial<Subscription> & { id: string; userId: string }
  ): Promise<void>;

  saveLoan(loan: Loan): Promise<void>;
  updateLoan(loan: Partial<Loan> & { id: string; userId: string }): Promise<void>;

  saveReceipt(receipt: ReceiptRecord): Promise<void>;
  saveNotification(notification: NotificationItem): Promise<void>;
  saveNotificationIdempotent(notification: NotificationItem): Promise<{
    created: boolean;
    deduplicated: boolean;
    notification: NotificationItem;
  }>;
  markNotificationRead(id: string, userId: string, isRead?: boolean): Promise<boolean>;
  markAllNotificationsRead(userId: string): Promise<number>;
  getNotificationPreferencesForUser(userId: string): Promise<NotificationPreferences | null>;
  saveNotificationPreferences(prefs: NotificationPreferences): Promise<void>;

  saveKycRecord(kyc: KycRecord): Promise<void>;
  updateKycRecord(kyc: Partial<KycRecord> & { id: string; userId: string }): Promise<void>;

  createTransactionAtomic(data: {
    transaction: Transaction;
    account?: FinancialAccount;
    newBalance?: number;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    transaction: Transaction;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }>;

  updateTransactionAtomic(data: {
    transaction: Transaction;
    account?: FinancialAccount;
    newBalance?: number;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    transaction: Transaction;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
    updatedOldBalance?: number;
  }>;

  deleteTransactionAtomic(data: {
    transactionId: string;
    userId: string;
    account?: FinancialAccount;
    revertedBalance?: number;
    auditEvent?: AuditEvent;
  }): Promise<{
    success: boolean;
    revertedBalance?: number;
    revertedAvailableBalance?: number;
    deletedTransactionIds?: string[];
    updatedAccounts?: Array<{
      accountId: string;
      currentBalance: number;
      availableBalance: number;
    }>;
  }>;

  createTransferAtomic(data: {
    userId: string;
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    outgoingTransaction: Transaction;
    incomingTransaction: Transaction;
    auditEvent?: AuditEvent;
    ledgerRecords?: BlockchainRecord[];
  }): Promise<{
    success: boolean;
    outgoingTransaction: Transaction;
    incomingTransaction: Transaction;
    fromAccountBalance: number;
    fromAccountAvailableBalance: number;
    toAccountBalance: number;
    toAccountAvailableBalance: number;
  }>;

  reverseTransactionAtomic(data: {
    userId: string;
    originalTransactionIds: string[];
    reversalTransactions: Transaction[];
    auditEvent?: AuditEvent;
    ledgerRecords?: BlockchainRecord[];
  }): Promise<{
    success: boolean;
    reversalTransactions: Transaction[];
    updatedAccounts: Array<{
      accountId: string;
      currentBalance: number;
      availableBalance: number;
    }>;
  }>;

  payBillAtomic(data: {
    bill: Bill;
    transaction: Transaction;
    account: FinancialAccount;
    newBalance?: number;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{ success: boolean; updatedBalance?: number; updatedAvailableBalance?: number }>;

  renewSubscriptionAtomic(data: {
    subscription: Subscription;
    nextRenewalDate: string;
    occurrence: RecurringOccurrence;
    transaction?: Transaction;
    account?: FinancialAccount;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    nextRenewalDate: string;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }>;

  payLoanEmiAtomic(data: {
    loan: Loan;
    paymentAmount?: number;
    principalReduction?: number;
    transaction: Transaction;
    account: FinancialAccount;
    newBalance?: number;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
    updatedOutstandingBalance?: number;
    updatedRemainingMonths?: number;
    updatedStatus?: LoanStatus;
  }>;

  contributeGoalAtomic(data: {
    goalId: string;
    userId: string;
    amount: number;
    contributionId: string;
    date: string;
    notes?: string;
    transaction?: Transaction;
    account?: FinancialAccount;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    updatedGoalAmount: number;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }>;

  withdrawGoalAtomic(data: {
    goalId: string;
    userId: string;
    amount: number;
    contributionId: string;
    date: string;
    notes?: string;
    transaction?: Transaction;
    account?: FinancialAccount;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    updatedGoalAmount: number;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }>;

  claimIdempotencyKey(params: {
    userId: string;
    key: string;
    method: string;
    path: string;
    requestHash: string;
    ttlMs?: number;
  }): Promise<IdempotencyClaimResult>;
  completeIdempotencyKey(params: {
    userId: string;
    key: string;
    statusCode: number;
    responseBody: string;
  }): Promise<void>;
  releaseIdempotencyKey(userId: string, key: string): Promise<void>;

  deleteTransaction(id: string, userId?: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  deleteSessionByToken(token: string): Promise<void>;
  deleteAccount(id: string, userId?: string): Promise<void>;
  deleteBill(id: string, userId?: string): Promise<void>;
  deleteSubscription(id: string, userId?: string): Promise<void>;
  deleteLoan(id: string, userId?: string): Promise<void>;
  deleteGoal(id: string, userId?: string): Promise<void>;
  deleteBudget(id: string, userId?: string): Promise<void>;
  deleteReceipt(id: string, userId?: string): Promise<void>;
  deleteNotification(id: string, userId?: string): Promise<void>;
  deleteUserAccountPermanently(
    userId: string
  ): Promise<{ success: boolean; deletedEntitiesCount: number }>;

  getUserById(userId: string): Promise<User | null>;
  getUserByEmail(email: string): Promise<User | null>;
  createUser(user: User): Promise<void>;
  updateUser(user: Partial<User> & { id: string }): Promise<void>;
  getProfileForUser(userId: string): Promise<UserProfile | null>;
  createProfile(profile: UserProfile): Promise<void>;
  updateProfile(profile: Partial<UserProfile> & { userId: string }): Promise<void>;
  getSessionByToken(token: string): Promise<UserSession | null>;
  getSessionsForUser(userId: string): Promise<UserSession[]>;
  createSession(session: UserSession): Promise<void>;
  updateSessionActivity(sessionId: string, lastActiveAt: string): Promise<void>;
  revokeSessionByIdForUser(sessionId: string, userId: string, reason?: string): Promise<boolean>;
  revokeAllSessionsForUser(
    userId: string,
    exceptSessionId?: string,
    reason?: string
  ): Promise<number>;
  rotateSessionAtomic(
    oldSessionId: string | undefined,
    newSession: UserSession,
    reason?: string
  ): Promise<void>;
  isTokenRevoked(token: string): Promise<boolean>;
  revokeToken(token: string, userId?: string, reason?: string): Promise<void>;

  saveEmailVerificationToken(token: string, userId: string, expiresAt: number): Promise<void>;
  getEmailVerificationToken(
    token: string
  ): Promise<{ token: string; userId: string; expiresAt: number; used: boolean } | null>;
  consumeEmailVerificationToken(token: string): Promise<void>;
  consumeEmailVerificationTokenAtomic(token: string): Promise<{ userId: string } | null>;

  savePasswordResetToken(token: string, userId: string, expiresAt: number): Promise<void>;
  getPasswordResetToken(
    token: string
  ): Promise<{ token: string; userId: string; expiresAt: number; used: boolean } | null>;
  consumePasswordResetToken(token: string): Promise<void>;
  consumePasswordResetTokenAtomic(token: string): Promise<{ userId: string } | null>;

  saveMfaChallengeTicket(ticket: string, userId: string, expiresAt: number): Promise<void>;
  getMfaChallengeTicket(
    ticket: string
  ): Promise<{ ticket: string; userId: string; expiresAt: number } | null>;
  consumeMfaChallengeTicket(ticket: string): Promise<void>;
  consumeMfaChallengeTicketAtomic(ticket: string): Promise<{ userId: string } | null>;

  claimTotpTimeStepAtomic(userId: string, timeStep: number): Promise<boolean>;
  consumeRecoveryCodeAtomic(
    userId: string,
    inputCode: string
  ): Promise<{ valid: boolean; remainingCount: number }>;

  checkRateLimit(
    key: string,
    limit: number,
    windowMs: number
  ): Promise<{ allowed: boolean; retryAfterSeconds?: number }>;

  hydrateUserTenantData(userId: string, dbInstance: any): Promise<void>;
  syncFromMemoryDb(dbInstance: any): Promise<void>;
  hydrateMemoryDb(dbInstance: any): Promise<void>;
  hasExistingData(): Promise<boolean>;

  saveBlockchainBlock(block: BlockchainBlock): Promise<void>;
  saveBlockchainRecord(record: BlockchainRecord): Promise<void>;
  loadBlockchainState(): Promise<{ blocks: BlockchainBlock[]; records: BlockchainRecord[] }>;
  appendLedgerBlockAtomic(input: {
    genesisBlock: BlockchainBlock;
    channelId: string;
    mspId: string;
    endorsements: string[];
    record: Omit<
      BlockchainRecord,
      'blockNumber' | 'revisionNumber' | 'previousRecordHash' | 'supersedesRecordId' | 'recordIndex'
    > & {
      revisionNumber?: number;
      previousRecordHash?: string;
      supersedesRecordId?: string;
      recordIndex?: number;
    };
  }): Promise<{ block: BlockchainBlock; record: BlockchainRecord }>;
  getBlockchainRecordHistory(recordId: string): Promise<BlockchainRecord[]>;
  saveLedgerCheckpoint(checkpoint: LedgerCheckpoint): Promise<void>;
  getLedgerCheckpoints(limit?: number): Promise<LedgerCheckpoint[]>;

  getImportBatchesForUser(userId: string): Promise<ImportBatchRecord[]>;
  getImportBatchForUser(batchId: string, userId: string): Promise<ImportBatchRecord | null>;
  getTransactionsByImportBatch(batchId: string, userId: string): Promise<Transaction[]>;
  commitImportBatchAtomic(data: {
    batch: ImportBatchRecord;
    transactions: Transaction[];
    account?: FinancialAccount;
    auditEvent: AuditEvent;
    ledgerRecords: BlockchainRecord[];
  }): Promise<{
    batch: ImportBatchRecord;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }>;
  rollbackImportBatchAtomic(data: {
    batchId: string;
    userId: string;
    auditEvent: AuditEvent;
  }): Promise<{
    batch: ImportBatchRecord;
    deletedCount: number;
    deletedTransactionIds: string[];
    accountId?: string;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }>;

  saveExchangeRatesBatch(records: ExchangeRateRecord[]): Promise<void>;
  getExchangeRates(baseCurrency: string): Promise<ExchangeRateRecord[]>;
  clearExchangeRates(baseCurrency?: string): Promise<void>;

  saveCategoryFeedback(record: CategoryFeedbackRecord): Promise<void>;
  getCategoryFeedbackForUser(userId: string): Promise<CategoryFeedbackRecord[]>;
  deleteCategoryFeedbackForUser(id: string, userId: string): Promise<boolean>;

  saveAnomalyFeedback(record: AnomalyFeedbackRecord): Promise<void>;
  getAnomalyFeedbackForUser(userId: string): Promise<AnomalyFeedbackRecord[]>;

  saveAiActionProposal(proposal: AiActionProposal): Promise<void>;
  getAiActionProposalForUser(id: string, userId: string): Promise<AiActionProposal | null>;
  updateAiActionProposalStatus(
    id: string,
    userId: string,
    status: AiActionProposalStatus,
    executedRecordId?: string,
    confirmedAt?: string
  ): Promise<boolean>;
}
