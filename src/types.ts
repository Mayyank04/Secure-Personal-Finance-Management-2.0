export type TransactionType = 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'REFUND' | 'ADJUSTMENT';

export type TransactionCategory =
  | 'Food'
  | 'Groceries'
  | 'Transport'
  | 'Shopping'
  | 'Entertainment'
  | 'Bills'
  | 'Utilities'
  | 'Healthcare'
  | 'Education'
  | 'Travel'
  | 'Subscriptions'
  | 'Rent'
  | 'Insurance'
  | 'Investment'
  | 'Salary'
  | 'Freelance'
  | 'Other';

export type PaymentMethod =
  | 'Credit Card'
  | 'Debit Card'
  | 'UPI / Instant Transfer'
  | 'Bank Transfer'
  | 'Cash'
  | 'Net Banking';

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'USER' | 'ADMIN' | 'AUDITOR';
  mfaEnabled: boolean;
  isEmailVerified?: boolean;
  lastLoginAt?: string;
}

export interface UserProfile {
  userId: string;
  preferredCurrency: 'INR' | 'USD' | 'EUR' | 'GBP';
  monthlyIncomeRange: string;
  majorCategories: TransactionCategory[];
  budgetThresholds: {
    normalWarning: number;
    highWarning: number;
    critical: number;
  };
  privacySettings: {
    aiPersonalizationConsent: boolean;
    dataSharingConsent: boolean;
    analyticsPermission: boolean;
    blockchainAuditConsent: boolean;
  };
  retentionDays?: number;
  onboardingCompleted: boolean;
}

export interface Transaction {
  id: string;
  userId: string;
  accountId?: string;
  accountName?: string;
  receiptId?: string;
  billId?: string;
  source?:
    | 'MANUAL'
    | 'CSV_IMPORT'
    | 'SANDBOX_BANK'
    | 'SANDBOX_UPI'
    | 'RECEIPT_SCAN'
    | 'VOICE_ENTRY'
    | 'VOICE_ASSISTANT';
  date: string;
  description: string;
  cleanDescription?: string;
  amount: number;
  type: TransactionType;
  category: TransactionCategory;
  paymentMethod: PaymentMethod;
  merchant: string;
  notes?: string;
  isRecurring?: boolean;
  recurringFrequency?: 'MONTHLY' | 'WEEKLY' | 'ANNUAL';
  aiConfidence: number;
  aiPredictedCategory?: TransactionCategory;
  userCorrected?: boolean;
  transferGroupId?: string;
  transferDirection?: 'OUT' | 'IN';
  counterpartyAccountId?: string;
  counterpartyAccountName?: string;
  adjustmentDirection?: 'CREDIT' | 'DEBIT';
  reversedTransactionId?: string;
  isReversed?: boolean;
  importBatchId?: string;
  originalCurrency?: string;
  originalAmount?: number;
  exchangeRate?: number;
  convertedCurrency?: string;
  blockchainHash: string;
  blockNumber: number;
  blockchainVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AccountType =
  | 'BANK'
  | 'SAVINGS'
  | 'CREDIT_CARD'
  | 'DEBIT_CARD'
  | 'UPI'
  | 'CASH'
  | 'INVESTMENT'
  | 'ASSET'
  | 'LIABILITY';
export type AccountStatus = 'ACTIVE' | 'INACTIVE' | 'CLOSED';

export interface FinancialAccount {
  id: string;
  userId: string;
  name: string;
  institution: string;
  accountType: AccountType;
  maskedIdentifier: string;
  currency: string;
  openingBalance: number;
  currentBalance: number;
  availableBalance: number;
  creditLimit?: number;
  status: AccountStatus;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export type BillStatus = 'UPCOMING' | 'DUE_SOON' | 'PAID' | 'OVERDUE' | 'CANCELLED';
export type BillFrequency = 'MONTHLY' | 'WEEKLY' | 'QUARTERLY' | 'ANNUAL' | 'ONE_TIME';

export interface Bill {
  id: string;
  userId: string;
  name: string;
  merchant: string;
  amount: number;
  category: TransactionCategory;
  dueDate: string;
  frequency: BillFrequency;
  anchorDay?: number;
  timezone?: string;
  reminderDaysBefore?: number;
  accountId?: string;
  accountName?: string;
  status: BillStatus;
  linkedTransactionId?: string;
  notes?: string;
  autoPaid?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type SubscriptionStatus = 'ACTIVE' | 'PAUSED' | 'CANCELLED';
export type SubscriptionFrequency = 'MONTHLY' | 'ANNUAL' | 'WEEKLY' | 'QUARTERLY';

export interface Subscription {
  id: string;
  userId: string;
  merchant: string;
  name: string;
  category: TransactionCategory;
  amount: number;
  frequency: SubscriptionFrequency;
  anchorDay?: number;
  timezone?: string;
  reminderDaysBefore?: number;
  nextBillingDate: string;
  nextRenewalDate?: string;
  monthlyCost: number;
  annualCost: number;
  accountId?: string;
  accountName?: string;
  status: SubscriptionStatus;
  linkedTransactionId?: string;
  previousAmount?: number;
  priceChangeDetected?: boolean;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export type RecurringOccurrenceStatus =
  'PLANNED' | 'REMINDER_SENT' | 'OVERDUE' | 'MISSED' | 'PAID' | 'SKIPPED' | 'CANCELLED';

export interface RecurringOccurrence {
  id: string;
  userId: string;
  sourceType: 'BILL' | 'SUBSCRIPTION';
  sourceId: string;
  occurrenceKey: string;
  scheduledDate: string;
  amount: number;
  status: RecurringOccurrenceStatus;
  linkedTransactionId?: string;
  settledAt?: string;
  sourceName?: string;
  merchant?: string;
  category?: TransactionCategory;
  accountId?: string;
  accountName?: string;
  createdAt: string;
  updatedAt: string;
}

export type LoanType =
  | 'PERSONAL_LOAN'
  | 'EDUCATION_LOAN'
  | 'HOME_LOAN'
  | 'VEHICLE_LOAN'
  | 'CREDIT_CARD'
  | 'CREDIT_CARD_DEBT'
  | 'OTHER'
  | 'OTHER_DEBT';
export type LoanRateType = 'FIXED' | 'VARIABLE';
export type LoanStatus = 'ACTIVE' | 'PAID_OFF' | 'CLOSED' | 'DEFAULTED';

export interface Loan {
  id: string;
  userId: string;
  lender: string;
  loanName: string;
  loanType: LoanType;
  rateType?: LoanRateType;
  principal: number;
  outstandingBalance: number;
  interestRate: number;
  emi: number;
  dueDate: string;
  startDate: string;
  maturityDate: string;
  tenureMonths?: number;
  remainingMonths?: number;
  status: LoanStatus;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AmortizationInstallment {
  installmentNumber: number;
  dueDate: string;
  openingBalance: number;
  payment: number;
  principal: number;
  interest: number;
  closingBalance: number;
  isFinalAdjustment: boolean;
}

export interface LoanAmortizationSchedule {
  loanId?: string;
  rateType: LoanRateType;
  annualInterestRate: number;
  monthlyEmi: number;
  installmentCount: number;
  totalPrincipal: number;
  totalInterest: number;
  totalPayable: number;
  estimatedPayoffDate: string | null;
  roundingPolicy: string;
  rateAssumptionNote: string;
  lenderDisclaimer: string;
  schedule: AmortizationInstallment[];
}

export interface LoanPrepaymentScenario {
  rateType: LoanRateType;
  extraLumpSum: number;
  extraMonthlyPayment: number;
  baselineMonths: number;
  baselineTotalInterest: number;
  acceleratedMonths: number;
  acceleratedTotalInterest: number;
  monthsSaved: number;
  interestSaved: number;
  acceleratedPayoffDate: string | null;
  rateAssumptionNote: string;
  lenderDisclaimer: string;
}

export interface ReceiptItem {
  name?: string;
  description?: string;
  qty?: number;
  price?: number;
  unitPrice?: number;
  total?: number;
}

export interface ReceiptRecord {
  id: string;
  userId: string;
  merchant: string;
  date: string;
  amount: number;
  tax: number;
  currency?: string;
  paymentMethod?: PaymentMethod;
  items: ReceiptItem[];
  ocrText: string;
  ocrConfidence: number;
  category: TransactionCategory;
  processingStatus: 'UNLINKED' | 'LINKED' | 'NEEDS_REVIEW';
  linkedTransactionId?: string;
  privateFileId?: string;
  hasAttachment?: boolean;
  imageData?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BudgetAlertItem {
  scope: 'OVERALL' | 'CATEGORY';
  category?: string;
  severity: 'CAUTION' | 'CRITICAL' | 'EXCEEDED';
  utilizationPct: number;
  spent: number;
  limit: number;
  overage: number;
  message: string;
}

export interface BudgetCategoryProgress {
  category: TransactionCategory;
  allocatedAmount: number;
  allocated?: number;
  spent: number;
  remaining: number;
  overage: number;
  utilizationPct: number;
  status: 'ZERO_BUDGET' | 'ON_TRACK' | 'CAUTION' | 'CRITICAL' | 'EXCEEDED';
}

export interface Budget {
  id: string;
  userId: string;
  month: string;
  totalBudget: number;
  categoryBudgets: BudgetCategoryProgress[];
  rolloverEnabled: boolean;
  alertThresholds: {
    normal: number;
    high: number;
    exceeded: number;
  };
  currency?: string;
  rolloverCarryIn?: number;
  effectiveBudget?: number;
  spentAmount?: number;
  remainingAmount?: number;
  overspendAmount?: number;
  progressPercent?: number;
  status?: 'ZERO_BUDGET' | 'ON_TRACK' | 'CAUTION' | 'CRITICAL' | 'EXCEEDED';
  alerts?: BudgetAlertItem[];
  allocationTotal?: number;
  isAllocationOverCap?: boolean;
  excludedForeignCurrency?: {
    count: number;
    currencies: string[];
    totalByCurrency: Record<string, number>;
  };
  projection?: {
    daysElapsed: number;
    daysInMonth: number;
    daysRemaining: number;
    dailyBurnRate: number;
    projectedMonthEndTotal: number;
    projectedVariance: number;
    isCurrentMonth: boolean;
  };
  createdAt: string;
  updatedAt: string;
}

export interface GoalContributionRecord {
  id: string;
  goalId: string;
  userId: string;
  transactionId?: string;
  entryType: 'CONTRIBUTION' | 'WITHDRAWAL';
  amount: number;
  date: string;
  notes?: string;
  createdAt: string;
}

export interface SavingsGoal {
  id: string;
  userId: string;
  title: string;
  targetAmount: number;
  currentAmount: number;
  targetDate: string;
  monthlyContribution: number;
  priority: 'LOW' | 'MEDIUM' | 'HIGH';
  category?: string;
  linkedAccountId?: string;
  linkedAccountName?: string;
  estimatedCompletionDate: string;
  progressPercent?: number;
  remainingAmount?: number;
  isCompleted?: boolean;
  status?: 'COMPLETED' | 'ON_TRACK' | 'BEHIND' | 'NO_TARGET_DATE';
  requiredMonthlyPace?: number;
  daysRemaining?: number;
  createdAt: string;
  updatedAt: string;
}

export interface RecurringPayment {
  id: string;
  userId: string;
  merchant: string;
  description: string;
  amount: number;
  frequency: 'MONTHLY' | 'WEEKLY' | 'ANNUAL';
  category: TransactionCategory;
  nextDueDate: string;
  status: 'ACTIVE' | 'PAUSED' | 'CANCELLED';
  previousAmount?: number;
  priceChanged?: boolean;
}

export interface Anomaly {
  id: string;
  userId: string;
  transactionId: string;
  transactionDescription: string;
  transactionAmount: number;
  transactionDate: string;
  category: TransactionCategory;
  deviationMultiplier: number;
  categoryHistoricalAverage: number;
  zScore: number;
  confidenceScore: number;
  status: 'PENDING_REVIEW' | 'CONFIRMED_NORMAL' | 'DISMISSED' | 'REPORTED';
  scope?: 'CATEGORY_BASELINE' | 'GLOBAL_EXTREME_VALUE';
  looMedian?: number;
  looMean?: number;
  looMad?: number;
  peerCount?: number;
  feedbackId?: string;
  feedbackNotes?: string;
  feedbackUpdatedAt?: string;
  flaggedReasons: string[];
  shapAttributions: {
    feature: string;
    impact: string;
    weight: number;
  }[];
  createdAt: string;
}

export interface AIInsight {
  id: string;
  userId: string;
  type:
    | 'SPENDING_PATTERN'
    | 'UNUSUAL_TRANSACTION'
    | 'FORECAST'
    | 'BUDGET_SUGGESTION'
    | 'SAVINGS_SUGGESTION'
    | 'RECURRING_ALERT'
    | 'BEHAVIOUR_TREND';
  title: string;
  message: string;
  severity: 'INFO' | 'WARNING' | 'ALERT' | 'SUCCESS';
  signalsUsed: string[];
  explanation: string;
  suggestedAction?: string;
  createdAt: string;
}

export interface SpendingForecast {
  userId: string;
  generatedAt: string;
  forecast7Days: {
    date: string;
    expectedSpending: number;
    lowerBound: number;
    upperBound: number;
  }[];
  forecast30DaysTotal: number;
  forecast30DaysRange: {
    min: number;
    max: number;
  };
  historicalMonthlyAverage: number;
  modelMetrics: {
    algorithm: string;
    meanAbsoluteError: number;
    rmse: number;
    rSquared: number;
    sampleSize: number;
  };
}

export interface BlockchainBlock {
  blockNumber: number;
  channelId: string;
  previousHash: string;
  merkleRoot: string;
  timestamp: string;
  transactionCount: number;
  endorsements: string[];
  records: BlockchainRecord[];
}

export interface BlockchainRecord {
  id: string;
  blockNumber: number;
  channelId: string;
  eventType:
    | 'TRANSACTION_RECORDED'
    | 'TRANSACTION_CORRECTED'
    | 'TRANSACTION_REVERSED'
    | 'USER_IDENTITY_REGISTERED'
    | 'CONSENT_GRANTED'
    | 'CONSENT_REVOKED'
    | 'BUDGET_COMMITTED'
    | 'SECURITY_EVENT';
  recordId: string;
  sha256Hash: string;
  mspId: string;
  timestamp: string;
  verificationStatus: 'VERIFIED' | 'REVOKED' | 'PENDING';
  txId: string;
  userId?: string;
  revisionNumber?: number;
  previousRecordHash?: string;
  supersedesRecordId?: string;
  correctionReason?: string;
  recordIndex?: number;
}

export interface LedgerCheckpoint {
  id: string;
  blockNumber: number;
  merkleRoot: string;
  chainLength: number;
  signatureAlgorithm: string;
  signature: string;
  anchorType: 'LOCAL_HMAC_CHECKPOINT' | 'EXTERNAL_ANCHOR';
  externalReference?: string;
  createdAt: string;
  signatureValid?: boolean;
}

export interface TamperSandboxResult {
  isolatedSandbox: true;
  realUserDataModified: false;
  scenario: 'MODIFIED_AMOUNT' | 'MISSING_BLOCK' | 'REORDERED_RECORDS' | 'INVALID_HASH';
  title: string;
  summary: string;
  baselineValid: boolean;
  tamperedValid: boolean;
  detectedViolations: string[];
  failedBlocks: number[];
  sampleBefore: Record<string, unknown>;
  sampleAfter: Record<string, unknown>;
  executedAt: string;
}

export interface NotificationItem {
  id: string;
  userId: string;
  type:
    | 'BUDGET_WARNING'
    | 'BUDGET_EXCEEDED'
    | 'BILL_REMINDER'
    | 'ANOMALY_ALERT'
    | 'SUBSCRIPTION_RENEWAL'
    | 'UNUSUAL_SPENDING'
    | 'GOAL_PROGRESS'
    | 'RECURRING_PAYMENT'
    | 'SECURITY_ALERT'
    | 'BLOCKCHAIN_VERIFICATION'
    | 'SYSTEM_NOTIFICATION';
  title: string;
  message: string;
  severity?: string;
  relatedRecordId?: string;
  timestamp: string;
  isRead: boolean;
  readAt?: string;
  actionUrl?: string;
  dedupeKey?: string;
  deliveryChannel?: 'IN_APP' | 'EMAIL' | 'PUSH';
  deliveryStatus?: 'DELIVERED' | 'SUPPRESSED_BY_PREFERENCE' | 'PROVIDER_UNAVAILABLE';
}

export interface NotificationPreferences {
  userId: string;
  inAppEnabled: boolean;
  budgetAlerts: boolean;
  billReminders: boolean;
  anomalyAlerts: boolean;
  subscriptionRenewals: boolean;
  securityAlerts: boolean;
  goalMilestones: boolean;
  emailEnabled: boolean;
  pushEnabled: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
  updatedAt: string;
}

export interface NotificationDeliveryCapabilities {
  inApp: {
    available: true;
    provider: string;
  };
  email: {
    available: boolean;
    provider: string;
    status: 'configured' | 'dev_capture' | 'blocked_no_provider';
    note: string;
  };
  push: {
    available: false;
    provider: string;
    status: 'not_configured';
    note: string;
  };
}

export interface VerificationResult {
  verified: boolean;
  recordId: string;
  recalculatedHash: string;
  blockchainHash: string;
  blockNumber: number;
  channelId: string;
  mspId: string;
  timestamp: string;
  status: 'VERIFIED' | 'MISMATCH_DETECTED' | 'NOT_FOUND_ON_CHAIN';
  diagnosticMessage: string;
  canonicalPayload?: string;
  revisionCount?: number;
  latestRevisionNumber?: number;
  revisionHistory?: Array<{
    id: string;
    blockNumber: number;
    eventType: BlockchainRecord['eventType'];
    revisionNumber: number;
    sha256Hash: string;
    previousRecordHash?: string;
    supersedesRecordId?: string;
    correctionReason?: string;
    timestamp: string;
  }>;
  tamperDetails?: {
    isTampered: boolean;
    differencesFound?: string[];
  };
}

export interface BlockchainStatus {
  blockHeight: number;
  channelId: string;
  ledgerType?: string;
  consensus: string;
  activeNodes: number;
  isDistributedNetwork?: boolean;
  totalRecordsAnchored: number;
  lastBlockHash: string;
  trustAssumptions?: string[];
}

export interface SecurityLog {
  id: string;
  userId?: string;
  action: string;
  ipAddress?: string;
  details: string;
  status: 'SUCCESS' | 'FAILURE' | 'WARNING';
  timestamp: string;
}

export interface ReceiptScanResult {
  merchant: string;
  date: string;
  totalAmount: number;
  taxAmount?: number;
  category: TransactionCategory;
  subcategory?: string;
  paymentMethod: PaymentMethod;
  items: ReceiptItem[];
  confidence: number;
  notes?: string;
  rawText?: string;
}

export interface VoiceParseResult {
  amount: number;
  category: TransactionCategory;
  subcategory?: string;
  merchant: string;
  type: TransactionType;
  date: string;
  paymentMethod: PaymentMethod;
  notes: string;
  confidence: number;
  transcript: string;
  reasons?: string[];
}

export interface CategoryPredictionResult {
  cleanDescription: string;
  extractedMerchant: string;
  predictedCategory: TransactionCategory;
  subcategory: string;
  confidence: number;
  isUncertain: boolean;
  learnedFromUserFeedback?: boolean;
  feedbackMatchId?: string;
  alternativeCategories?: Array<{ category: TransactionCategory; confidence: number }>;
  reasons: string[];
  explanation: string;
}

export interface ChronologicalBacktestMetrics {
  status: 'MEASURED' | 'INSUFFICIENT_DATA';
  selectedModel: 'TRAILING_MOVING_AVERAGE' | 'EWMA_DOW_SEASONAL' | 'NONE';
  algorithmLabel: string;
  trainStartDate: string | null;
  trainEndDate: string | null;
  testStartDate: string | null;
  testEndDate: string | null;
  trainDays: number;
  testDays: number;
  activeSpendDays: number;
  missingZeroDays: number;
  mae: number | null;
  rmse: number | null;
  smape: number | null;
  naiveBaselineMae: number | null;
  seasonalModelMae: number | null;
  skillScoreVsNaive: number | null;
  empiricalResidualP10: number | null;
  empiricalResidualP90: number | null;
  reason?: string;
}

export interface MultiHorizonSpendingForecast {
  userId: string;
  currency?: string;
  generatedAt: string;
  horizon: '7D' | '30D' | '90D';
  expectedSpending: number;
  expectedIncome: number | null;
  projectedBalance: number;
  projectedSavings: number | null;
  budgetRisk: {
    isAtRisk: boolean;
    riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'UNAVAILABLE';
    configuredMonthlyBudget?: number | null;
    projectedOverspend: number;
    message: string;
  };
  dailyPoints: {
    date: string;
    expectedSpending: number;
    lowerBound: number;
    upperBound: number;
  }[];
  forecast7Days: {
    date: string;
    expectedSpending: number;
    lowerBound: number;
    upperBound: number;
  }[];
  forecast30DaysTotal: number;
  forecast30DaysRange: {
    min: number;
    max: number;
  };
  forecast90DaysTotal: number;
  historicalMonthlyAverage: number;
  insufficientData: boolean;
  insufficientDataReason?: string;
  backtest?: ChronologicalBacktestMetrics;
  modelMetrics: {
    algorithm: string;
    meanAbsoluteError: number | null;
    rmse: number | null;
    smape?: number | null;
    rSquared: number | null;
    sampleSize: number;
  };
}

export interface CashFlowShortageDiagnosis {
  detected: boolean;
  firstShortageDate: string | null;
  lowestProjectedBalance: number;
  shortfallAmount: number;
  drivers: {
    title: string;
    date: string;
    amount: number;
    category: string;
  }[];
  explanation: string;
}

export interface AuthoritativeCashFlowResult {
  currency: string;
  currentLiquidBalance: number;
  upcomingObligationsTotal: number;
  projectedDiscretionaryOutflow: number;
  projectedEndOfHorizonBalance: number;
  horizonDays: number;
  insufficientHistoryForVariableSpend: boolean;
  shortage: CashFlowShortageDiagnosis;
  timeline: {
    date: string;
    description: string;
    amount: number;
    type: 'INCOME' | 'EXPENSE';
    status: 'ACTUAL' | 'SCHEDULED' | 'ESTIMATED';
    projectedBalance: number;
  }[];
}

export interface HonestEvaluationReport {
  generatedAt: string;
  currency: string;
  forecasting: ChronologicalBacktestMetrics;
  anomalyDetection: {
    status: 'MEASURED_FROM_USER_FEEDBACK' | 'UNMEASURED_NO_USER_LABELS';
    methodology: string;
    flaggedCount: number;
    refundAdjustedCount: number;
    reviewedCount: number;
    confirmedSuspiciousCount: number;
    confirmedNormalOrDismissedCount: number;
    correctedCategoryCount: number;
    measuredPrecision: number | null;
    measuredFalsePositiveRate: number | null;
    recall: null;
    recallNote: string;
  };
  categorization: {
    userCorrectionsLogged: number;
    totalTransactions: number;
    uncorrectedRatePct: number | null;
  };
}

export interface AuthoritativeAnalyticsSummary {
  currency: string;
  months: {
    month: string;
    label: string;
    income: number;
    fixedExpenses: number;
    discretionaryExpenses: number;
    netSavings: number;
  }[];
  categoryDistribution: {
    category: TransactionCategory;
    amount: number;
    percentage: number;
  }[];
  liquidReserves: number;
  avgMonthlyIncome: number;
  avgMonthlyExpense: number;
  measuredSavingsRatePct: number | null;
  emergencyRunwayMonths: number | null;
  cadence: {
    weekdayAmount: number;
    weekendAmount: number;
    weekdayPct: number;
    weekendPct: number;
  };
  essentialSplit: {
    fixedAmount: number;
    discretionaryAmount: number;
    fixedPct: number;
    discretionaryPct: number;
  };
  insufficientData: boolean;
}

export interface BudgetRecommendation {
  category: TransactionCategory;
  currentBudget: number;
  historicalAverage: number;
  recommendedBudget: number;
  reason: string;
  difference: number;
  percentChange: number;
  riskStatus: 'OVER_LIMIT' | 'UNDER_UTILIZED' | 'STABLE';
}

export interface GoalRecommendation {
  goalId: string;
  title: string;
  currentAmount: number;
  targetAmount: number;
  remaining: number;
  currentMonthlyContribution: number;
  requiredMonthlyContribution: number;
  projectedCompletionDate: string;
  targetDate: string;
  isAtRisk: boolean;
  riskReason?: string;
  actionableAdvice: string;
}

export interface RecurringDetectionFlag {
  id: string;
  type: 'PRICE_INCREASE' | 'UNUSUAL_CHARGE' | 'DUPLICATE_SUBSCRIPTION' | 'INACTIVE_SUBSCRIPTION';
  merchant: string;
  message: string;
  details: string;
  severity: 'ALERT' | 'WARNING' | 'INFO';
}

export interface RecurringTelemetry {
  subscriptions: RecurringPayment[];
  flags: RecurringDetectionFlag[];
  totalMonthlyBurn: number;
  totalAnnualBurn: number;
}

export interface WhatIfSimulationResult {
  scenarioName: string;
  currentBalance: number;
  purchaseAmount: number;
  newBalance: number;
  monthlySavingsBefore: number;
  monthlySavingsAfter: number;
  budgetImpact: {
    category: string;
    currentSpent: number;
    limit: number;
    afterAmount: number;
    exceeds: boolean;
  }[];
  goalImpact: {
    goalTitle: string;
    originalDate: string;
    delayedDate: string;
    delayMonths: number;
    impactSummary: string;
  }[];
  healthScoreBefore: number;
  healthScoreAfter: number;
  feasibility: 'HIGH_SAFETY' | 'MODERATE_TIGHT' | 'HIGH_RISK';
  verdict: string;
}

export interface AiTestCaseItem {
  id: string;
  name: string;
  category: string;
  inputDescription: string;
  expectedBehavior: string;
  status: 'PASSED' | 'FAILED' | 'PENDING';
  executionTimeMs: number;
  actualOutput: any;
  groundedSignal: string;
}

export interface CashFlowEvent {
  date: string;
  label: string;
  amount: number;
  type: 'INCOME' | 'EXPENSE' | 'BILL' | 'SUBSCRIPTION';
  category: string;
  status: 'ACTUAL' | 'ESTIMATED' | 'FORECAST';
  runningBalance: number;
}

export interface CashFlowTimeline {
  startingBalance: number;
  projectedEndingBalance: number;
  totalExpectedInflow: number;
  totalExpectedOutflow: number;
  events: CashFlowEvent[];
}

export interface ModelEvaluationMetrics {
  categorization: {
    accuracy: number;
    precision: number;
    recall: number;
    f1Score: number;
    totalEvaluated: number;
    userCorrectionsLogged: number;
  };
  anomalyDetection: {
    detectionRate: number;
    falsePositiveRate: number;
    zScoreThreshold: number;
    madThreshold: number;
    anomaliesFlagged: number;
  };
  forecasting: {
    algorithm: string;
    meanAbsoluteError: number;
    rmse: number;
    rSquared: number;
    evaluationWindow: string;
  };
}

export interface UserSession {
  id: string;
  token: string;
  userId: string;
  device: string;
  browser: string;
  ip: string;
  location: string;
  createdAt: string;
  lastActiveAt: string;
  isCurrent: boolean;
}

export interface MonthlyReportData {
  month: string;
  user: { id: string; name: string; email: string };
  summary: {
    totalIncome: number;
    totalExpense: number;
    netSavings: number;
    savingsRate: number;
    transactionCount: number;
    anomalyCount: number;
  };
  categoryBreakdown: {
    category: string;
    amount: number;
    percentage: number;
  }[];
  anomaliesSummary: {
    description: string;
    amount: number;
    date: string;
    category: string;
    deviation: number;
  }[];
  cryptographicSeal: {
    sha256Attestation: string;
    ledgerChannel: string;
    mspId: string;
    timestamp: string;
    blockHeight: number;
  };
}

export interface DashboardData {
  currency: string;
  preferredCurrency?: string;
  totalNetWorth?: number;
  availableBalance?: number;
  totalBalance: number;
  totalAssets?: number;
  totalAccountLiabilities?: number;
  totalLoanLiabilities?: number;
  totalLiabilities?: number;
  netLiquidBalance?: number;
  monthlyIncome: number;
  monthlyExpenses: number;
  periodIncome?: number;
  periodExpenses?: number;
  netSavings?: number;
  savingsRate?: number;
  totalSavings: number;
  hasBudget?: boolean;
  budgetMonth?: string;
  totalBudget: number;
  budgetSpent?: number;
  budgetRemaining: number;
  budgetOverspend?: number;
  budgetAdherenceRatio: number;
  budgetCategories?: {
    category: string;
    allocated: number;
    spent: number;
    remaining: number;
    utilizationPct: number;
  }[];
  financialHealth: {
    hasData?: boolean;
    score: number;
    status: 'EXCELLENT' | 'GOOD' | 'FAIR' | 'NEEDS_ATTENTION' | 'NO_DATA';
    components: { label: string; score: number; max: number; note: string }[];
    summary: string;
  };
  categoryDistribution: {
    category: string;
    amount: number;
    percentage: number;
  }[];
  monthlyComparison: {
    monthKey?: string;
    month: string;
    income: number;
    expenses: number;
    savings: number;
  }[];
  spendingTrend: {
    date: string;
    fullDate?: string;
    amount: number;
    income?: number;
    net?: number;
  }[];
  anomaliesCount: number;
  recentTransactions: Transaction[];
  periodTransactionCount?: number;
  totalTransactionsCount?: number;
  isEmptyPeriod?: boolean;
  hasAnyTransactions?: boolean;
  upcomingRecurring: RecurringPayment[];
  activeSubscriptions?: Subscription[];
  upcomingBills?: Bill[];
  upcomingBillsTotal?: number;
  savingsGoals: SavingsGoal[];
  accounts?: FinancialAccount[];
  accountsByCurrency?: {
    currency: string;
    accountCount: number;
    assets: number;
    liabilities: number;
    netBalance: number;
    availableBalance: number;
  }[];
  hasMultipleCurrencies?: boolean;
  debtSummary?: any;
  insights?: {
    id: string;
    title: string;
    message: string;
    severity: 'INFO' | 'WARNING' | 'SUCCESS' | 'ALERT';
    actionLabel: string;
    targetTab: string;
  }[];
  filters?: {
    period: string;
    startDate: string;
    endDate: string;
    periodLabel: string;
    focusMonth: string;
    accountId: string | null;
  };
  reconciliation?: {
    accountsReconciled: boolean;
    scopedAccountsCount: number;
    transactionsCountInPeriod: number;
    netWorthEqualsAssetsMinusLiabilities: boolean;
    computedAt: string;
  };
}

export type KycStatus = 'NOT_STARTED' | 'PENDING' | 'UNDER_REVIEW' | 'VERIFIED' | 'REJECTED';
export type KycDocumentType =
  'DEMO_ID' | 'PASSPORT' | 'DRIVING_LICENSE' | 'NATIONAL_ID' | 'VOTER_ID';

export interface KycRecord {
  id: string;
  userId: string;
  fullName: string;
  dateOfBirth: string;
  address: string;
  country: string;
  documentType: KycDocumentType;
  documentNumber: string;
  maskedDocumentNumber: string;
  status: KycStatus;
  documentImageUri?: string;
  ocrExtractedData?: {
    name?: string;
    dob?: string;
    docNumber?: string;
    confidence?: number;
  };
  reviewerNotes?: string;
  submittedAt?: string;
  verifiedAt?: string;
  rejectionReason?: string;
  createdAt: string;
  updatedAt: string;
}

export type ImportBatchStatus = 'COMPLETED' | 'ROLLED_BACK' | 'FAILED';
export type StatementDateFormat = 'AUTO' | 'YMD' | 'MDY' | 'DMY';

export interface StatementColumnMapping {
  dateColumn: string;
  descriptionColumn: string;
  amountColumn?: string;
  debitColumn?: string;
  creditColumn?: string;
  typeColumn?: string;
  categoryColumn?: string;
  methodColumn?: string;
  currencyColumn?: string;
}

export interface ImportBatchErrorItem {
  rowIndex: number;
  reason: string;
  rawDate?: string;
  rawDescription?: string;
  rawAmount?: string;
}

export interface StatementPreviewRow {
  rowIndex: number;
  rawDate: string;
  parsedDate: string;
  rawDescription: string;
  cleanDescription: string;
  rawAmount: string;
  parsedAmount: number;
  type: 'INCOME' | 'EXPENSE';
  detectedCurrency?: string;
  predictedCategory: TransactionCategory;
  aiConfidence: number;
  paymentMethod: PaymentMethod;
  merchant: string;
  fingerprint: string;
  isDuplicate: boolean;
  isIntraFileDuplicate: boolean;
  duplicateReason?: string;
  isValid: boolean;
  validationError?: string;
}

export interface StatementPreviewResponse {
  fileName: string;
  fileHash: string;
  encoding: string;
  delimiter: string;
  detectedHeaders: string[];
  mapping: StatementColumnMapping;
  detectedDateFormat: Exclude<StatementDateFormat, 'AUTO'>;
  detectedCurrency: string | null;
  currencyMismatchWarning: string | null;
  totalRows: number;
  truncatedRowCount: number;
  summary: {
    totalRows: number;
    validCount: number;
    invalidCount: number;
    duplicateCount: number;
    intraFileDuplicateCount: number;
  };
  errors: ImportBatchErrorItem[];
  previewRows: StatementPreviewRow[];
  localProcessingNotice: string;
}

export interface ImportBatchRecord {
  id: string;
  userId: string;
  accountId?: string;
  fileName: string;
  fileHash: string;
  detectedCurrency?: string;
  totalRows: number;
  importedCount: number;
  skippedCount: number;
  failedCount: number;
  netBalanceDelta: number;
  status: ImportBatchStatus;
  errors: ImportBatchErrorItem[];
  importedTransactionIds: string[];
  createdAt: string;
  rolledBackAt?: string;
}
