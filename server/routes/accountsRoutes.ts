import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { blockchainAdapter } from '../blockchain.js';
import {
  sendSuccess,
  sendError,
  parseNonNegativeAmount,
  parsePositiveAmount,
} from '../apiResponse.js';
import { normalizeCurrency, roundMoney, toMinorUnits, fromMinorUnits } from '../core/money.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import {
  computeAccountReconciliation,
  computeAccountsPortfolioSummary,
  computeAvailableBalance,
  isValidAccountType,
  LIABILITY_ACCOUNT_TYPES,
} from '../services/accountService.js';
import type { FinancialAccount, AccountType, AccountStatus, Loan, Transaction } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
}

export const accountsRouter = Router();

async function loadAuthoritativeAccountTransactions(
  userId: string,
  accountId: string
): Promise<Transaction[]> {
  const adapter = getDatabaseAdapter();
  if (adapter.isInitialized()) {
    try {
      const rows = await adapter.query(
        `SELECT * FROM transactions WHERE user_id = $1 AND account_id = $2 ORDER BY date ASC, created_at ASC;`,
        [userId, accountId]
      );
      if (rows.length > 0 || userId !== 'usr-demo-fintech-01') {
        return rows.map((r: Record<string, unknown>) => ({
          id: String(r.id),
          userId: String(r.user_id),
          accountId: r.account_id ? String(r.account_id) : undefined,
          accountName: r.account_name ? String(r.account_name) : undefined,
          receiptId: r.receipt_id ? String(r.receipt_id) : undefined,
          billId: r.bill_id ? String(r.bill_id) : undefined,
          source: (r.source ? String(r.source) : 'MANUAL') as Transaction['source'],
          date: String(r.date || ''),
          description: String(r.description || ''),
          cleanDescription: r.clean_description ? String(r.clean_description) : undefined,
          amount: Number(r.amount ?? 0),
          type: String(r.type || 'EXPENSE') as Transaction['type'],
          category: String(r.category || 'Other') as Transaction['category'],
          paymentMethod: String(r.payment_method || 'Bank Transfer') as Transaction['paymentMethod'],
          merchant: String(r.merchant || ''),
          notes: r.notes ? String(r.notes) : undefined,
          isRecurring: Boolean(r.is_recurring),
          aiConfidence: Number(r.ai_confidence ?? 0),
          transferGroupId: r.transfer_group_id ? String(r.transfer_group_id) : undefined,
          transferDirection: r.transfer_direction
            ? (String(r.transfer_direction) as 'OUT' | 'IN')
            : undefined,
          counterpartyAccountId: r.counterparty_account_id
            ? String(r.counterparty_account_id)
            : undefined,
          adjustmentDirection: r.adjustment_direction
            ? (String(r.adjustment_direction) as 'CREDIT' | 'DEBIT')
            : undefined,
          reversedTransactionId: r.reversed_transaction_id
            ? String(r.reversed_transaction_id)
            : undefined,
          isReversed: Boolean(r.is_reversed),
          blockchainHash: String(r.blockchain_hash || ''),
          blockNumber: Number(r.block_number ?? 0),
          blockchainVerified: Boolean(r.blockchain_verified),
          createdAt: String(r.created_at || ''),
          updatedAt: String(r.updated_at || ''),
        }));
      }
    } catch {
      // fall through to memory only if DB query unavailable
    }
  }
  return db.getUserTransactions(userId).filter((t) => t.accountId === accountId);
}

async function loadAuthoritativeLoans(userId: string): Promise<Loan[]> {
  const adapter = getDatabaseAdapter();
  if (adapter.isInitialized()) {
    try {
      const rows = await adapter.query(
        `SELECT * FROM loans WHERE user_id = $1 ORDER BY outstanding_balance DESC;`,
        [userId]
      );
      if (rows.length > 0 || userId !== 'usr-demo-fintech-01') {
        return rows.map((r: Record<string, unknown>) => ({
          id: String(r.id),
          userId: String(r.user_id),
          lender: String(r.lender || ''),
          loanName: String(r.loan_name || ''),
          loanType: String(r.loan_type || 'PERSONAL_LOAN') as Loan['loanType'],
          principal: Number(r.principal ?? 0),
          outstandingBalance: Number(r.outstanding_balance ?? 0),
          interestRate: Number(r.interest_rate ?? 0),
          emi: Number(r.emi ?? 0),
          dueDate: String(r.due_date || ''),
          startDate: String(r.start_date || ''),
          maturityDate: String(r.maturity_date || ''),
          status: String(r.status || 'ACTIVE') as Loan['status'],
          createdAt: String(r.created_at || ''),
          updatedAt: String(r.updated_at || ''),
        }));
      }
    } catch {
      // fallback
    }
  }
  return db.getUserLoans(userId);
}

accountsRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const includeArchived = req.query.includeArchived !== 'false';
    const adapter = getDatabaseAdapter();

    let accounts: FinancialAccount[] = [];
    let loadedFromDb = false;

    if (adapter.isInitialized()) {
      try {
        const rows = await adapter.query(
          `SELECT * FROM accounts WHERE user_id = $1 ORDER BY created_at ASC;`,
          [userId]
        );
        loadedFromDb = true;
        accounts = rows.map((r: Record<string, unknown>) => ({
          id: String(r.id),
          userId: String(r.user_id),
          name: String(r.name),
          institution: String(r.institution || ''),
          accountType: String(r.account_type || 'BANK') as AccountType,
          maskedIdentifier: String(r.masked_identifier || '•••• 0000'),
          currency: String(r.currency || 'INR') as FinancialAccount['currency'],
          openingBalance: Number(r.opening_balance ?? 0),
          currentBalance: Number(r.current_balance ?? 0),
          availableBalance: Number(r.available_balance ?? r.current_balance ?? 0),
          creditLimit: r.credit_limit != null ? Number(r.credit_limit) : undefined,
          status: String(r.status || 'ACTIVE') as AccountStatus,
          isDemo: Boolean(r.is_demo),
          createdAt: String(r.created_at || ''),
          updatedAt: String(r.updated_at || ''),
        }));
      } catch {
        loadedFromDb = false;
      }
    }

    if ((!loadedFromDb || userId === 'usr-demo-fintech-01') && accounts.length === 0) {
      accounts = db.getUserAccounts(userId);
    }

    const loans = await loadAuthoritativeLoans(userId);
    const summary = computeAccountsPortfolioSummary(accounts, loans);
    const visibleAccounts = includeArchived
      ? accounts
      : accounts.filter((a) => a.status !== 'CLOSED');

    return sendSuccess(res, 200, {
      accounts: visibleAccounts,
      ...summary,
      liveBankConnectivity: false,
    });
  } catch {
    return sendError(res, 500, 'ACCOUNTS_FETCH_ERROR', 'Failed to retrieve accounts summary.');
  }
});

accountsRouter.post('/', idempotencyMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const {
      name,
      institution,
      accountType = 'BANK',
      maskedIdentifier,
      currency = 'INR',
      openingBalance = 0,
      creditLimit,
    } = req.body || {};

    if (!name || typeof name !== 'string' || name.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Account name is required.');
    }
    if (!institution || typeof institution !== 'string' || institution.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Financial institution is required.');
    }

    const normalizedType = String(accountType).toUpperCase();
    if (!isValidAccountType(normalizedType)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Unsupported account type. Valid types: BANK, SAVINGS, CASH, UPI, DEBIT_CARD, CREDIT_CARD, INVESTMENT, ASSET, LIABILITY.'
      );
    }
    const finalType: AccountType = normalizedType;

    // Allow signed opening balance on CREDIT_CARD / LIABILITY (negative = balance owed);
    // require non-negative on deposit/asset accounts.
    let balance = 0;
    if (LIABILITY_ACCOUNT_TYPES.has(finalType)) {
      const numVal = Number(openingBalance ?? 0);
      if (!Number.isFinite(numVal) || Math.abs(numVal) > 1e11) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Opening balance must be a valid finite amount.');
      }
      balance = roundMoney(numVal);
    } else {
      const parsedOpening = parseNonNegativeAmount(openingBalance, 'Opening balance');
      if (parsedOpening.error) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsedOpening.error);
      }
      balance = roundMoney(parsedOpening.value);
    }

    let numCreditLimit: number | undefined;
    if (finalType === 'CREDIT_CARD' && creditLimit !== undefined && creditLimit !== null && creditLimit !== '') {
      const parsedLimit = parsePositiveAmount(creditLimit, 'Credit limit');
      if (parsedLimit.error) return sendError(res, 400, 'VALIDATION_ERROR', parsedLimit.error);
      numCreditLimit = roundMoney(parsedLimit.value);
    }

    let safeCurrency: string;
    try {
      safeCurrency = normalizeCurrency(currency, 'INR');
    } catch (currErr: unknown) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        (currErr as { message?: string })?.message || 'Unsupported currency code.'
      );
    }

    const accountId = 'acc-' + crypto.randomBytes(6).toString('hex');
    const available = computeAvailableBalance(finalType, balance, numCreditLimit);
    const now = new Date().toISOString();

    const newAccount: FinancialAccount = {
      id: accountId,
      userId,
      name: name.trim(),
      institution: institution.trim(),
      accountType: finalType,
      maskedIdentifier:
        maskedIdentifier && String(maskedIdentifier).trim()
          ? String(maskedIdentifier).trim()
          : `•••• ${Math.floor(1000 + Math.random() * 9000)}`,
      currency: safeCurrency as FinancialAccount['currency'],
      openingBalance: balance,
      currentBalance: balance,
      availableBalance: available,
      creditLimit: numCreditLimit,
      status: 'ACTIVE',
      isDemo: false,
      createdAt: now,
      updatedAt: now,
    };

    const adapter = getDatabaseAdapter();
    await adapter.saveAccount(newAccount);
    db.accounts.set(accountId, newAccount);

    db.recordAuditEvent({
      userId,
      eventType: 'ACCOUNT_CREATED',
      description: `Created new ${finalType} account "${newAccount.name}" at ${newAccount.institution} (${newAccount.currency}).`,
    });

    return sendSuccess(res, 201, { account: newAccount }, 'Financial account created successfully.');
  } catch {
    return sendError(res, 500, 'ACCOUNT_CREATE_ERROR', 'Failed to create financial account.');
  }
});

accountsRouter.get('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const accountId = req.params.id;
    const adapter = getDatabaseAdapter();

    let acc = await adapter.getAccountForUser(accountId, userId);
    if (!acc && userId === 'usr-demo-fintech-01') {
      const memAcc = db.accounts.get(accountId);
      if (memAcc && memAcc.userId === userId) acc = memAcc;
    }

    if (!acc) {
      return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Financial account not found or inaccessible.');
    }

    const txs = await loadAuthoritativeAccountTransactions(userId, accountId);
    const reconciliation = computeAccountReconciliation(acc, txs);

    return sendSuccess(res, 200, { account: acc, reconciliation });
  } catch {
    return sendError(res, 500, 'ACCOUNT_FETCH_ERROR', 'Failed to retrieve account.');
  }
});

async function handleUpdateAccount(req: AuthenticatedRequest, res: Response) {
  try {
    const userId = req.userId!;
    const accountId = req.params.id;
    const adapter = getDatabaseAdapter();

    let acc = await adapter.getAccountForUser(accountId, userId);
    if (!acc && userId === 'usr-demo-fintech-01') {
      const memAcc = db.accounts.get(accountId);
      if (memAcc && memAcc.userId === userId) acc = memAcc;
    }

    if (!acc) {
      return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Financial account not found or inaccessible.');
    }

    const {
      name,
      institution,
      accountType,
      maskedIdentifier,
      creditLimit,
      openingBalance,
      currentBalance,
      status,
      currency,
    } = req.body || {};

    // Prevent silent un-audited balance tampering
    if (currentBalance !== undefined) {
      return sendError(
        res,
        400,
        'DIRECT_BALANCE_EDIT_FORBIDDEN',
        'Direct currentBalance edits are disabled to preserve ledger integrity. Record a transaction or use POST /api/accounts/:id/reconcile instead.'
      );
    }

    if (name !== undefined) {
      if (typeof name !== 'string' || name.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Account name cannot be empty.');
      }
      acc.name = name.trim();
    }

    if (institution !== undefined) {
      if (typeof institution !== 'string' || institution.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Institution cannot be empty.');
      }
      acc.institution = institution.trim();
    }

    if (accountType !== undefined) {
      const upperType = String(accountType).toUpperCase();
      if (!isValidAccountType(upperType)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid account type.');
      }
      acc.accountType = upperType;
    }

    if (maskedIdentifier !== undefined) {
      acc.maskedIdentifier = String(maskedIdentifier).trim();
    }

    if (creditLimit !== undefined) {
      if (creditLimit === null || creditLimit === '') {
        acc.creditLimit = undefined;
      } else {
        const parsedLimit = parsePositiveAmount(creditLimit, 'Credit limit');
        if (parsedLimit.error) return sendError(res, 400, 'VALIDATION_ERROR', parsedLimit.error);
        acc.creditLimit = roundMoney(parsedLimit.value);
      }
    }

    if (status !== undefined) {
      if (!['ACTIVE', 'INACTIVE', 'CLOSED'].includes(status)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Status must be ACTIVE, INACTIVE, or CLOSED.'
        );
      }
      acc.status = status as AccountStatus;
    }

    if (currency !== undefined) {
      const upperCurr = String(currency).toUpperCase();
      if (!['INR', 'USD', 'EUR', 'GBP'].includes(upperCurr)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Supported currencies are INR, USD, EUR, GBP.'
        );
      }
      acc.currency = upperCurr as FinancialAccount['currency'];
    }

    // Updating openingBalance atomically recomputes currentBalance from openingBalance + authoritative transactions
    if (openingBalance !== undefined) {
      const numVal = Number(openingBalance);
      if (!Number.isFinite(numVal) || Math.abs(numVal) > 1e11) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Opening balance must be a valid finite number.');
      }
      if (!LIABILITY_ACCOUNT_TYPES.has(acc.accountType) && numVal < 0) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Opening balance cannot be negative for deposit or asset accounts.'
        );
      }
      acc.openingBalance = roundMoney(numVal);
      const txs = await loadAuthoritativeAccountTransactions(userId, accountId);
      const recon = computeAccountReconciliation(acc, txs);
      acc.currentBalance = recon.expectedBalance;
    }

    acc.availableBalance = computeAvailableBalance(
      acc.accountType,
      acc.currentBalance,
      acc.creditLimit
    );
    acc.updatedAt = new Date().toISOString();

    await adapter.saveAccount(acc);
    db.accounts.set(acc.id, acc);

    db.recordAuditEvent({
      userId,
      eventType: 'ACCOUNT_UPDATED',
      description: `Updated details for account "${acc.name}".`,
    });

    return sendSuccess(res, 200, { account: acc }, 'Account updated successfully.');
  } catch {
    return sendError(res, 500, 'ACCOUNT_UPDATE_ERROR', 'Failed to update financial account.');
  }
}

accountsRouter.put('/:id', handleUpdateAccount);
accountsRouter.patch('/:id', handleUpdateAccount);

accountsRouter.patch('/:id/status', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const accountId = req.params.id;
    const adapter = getDatabaseAdapter();

    let acc = await adapter.getAccountForUser(accountId, userId);
    if (!acc && userId === 'usr-demo-fintech-01') {
      const memAcc = db.accounts.get(accountId);
      if (memAcc && memAcc.userId === userId) acc = memAcc;
    }

    if (!acc) {
      return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Financial account not found or inaccessible.');
    }

    const { status } = req.body || {};
    if (!status || !['ACTIVE', 'INACTIVE', 'CLOSED'].includes(status)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Invalid status value. Must be ACTIVE, INACTIVE, or CLOSED.'
      );
    }

    acc.status = status as AccountStatus;
    acc.updatedAt = new Date().toISOString();

    await adapter.saveAccount(acc);
    db.accounts.set(acc.id, acc);

    db.recordAuditEvent({
      userId,
      eventType: 'ACCOUNT_STATUS_CHANGED',
      description: `Account "${acc.name}" status changed to ${status}.`,
    });

    return sendSuccess(res, 200, { account: acc }, `Account status updated to ${status}.`);
  } catch {
    return sendError(res, 500, 'ACCOUNT_STATUS_ERROR', 'Failed to update account status.');
  }
});

accountsRouter.post('/:id/archive', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const accountId = req.params.id;
    const adapter = getDatabaseAdapter();

    const acc = await adapter.getAccountForUser(accountId, userId);
    if (!acc) {
      return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Financial account not found or inaccessible.');
    }

    acc.status = 'CLOSED';
    acc.updatedAt = new Date().toISOString();
    await adapter.saveAccount(acc);
    db.accounts.set(acc.id, acc);

    db.recordAuditEvent({
      userId,
      eventType: 'ACCOUNT_ARCHIVED',
      description: `Archived account "${acc.name}". Excluded from active net worth and new transaction writes.`,
    });

    return sendSuccess(res, 200, { account: acc }, `Account "${acc.name}" archived.`);
  } catch {
    return sendError(res, 500, 'ACCOUNT_ARCHIVE_ERROR', 'Failed to archive account.');
  }
});

accountsRouter.post('/:id/unarchive', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const accountId = req.params.id;
    const adapter = getDatabaseAdapter();

    const acc = await adapter.getAccountForUser(accountId, userId);
    if (!acc) {
      return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Financial account not found or inaccessible.');
    }

    acc.status = 'ACTIVE';
    acc.updatedAt = new Date().toISOString();
    await adapter.saveAccount(acc);
    db.accounts.set(acc.id, acc);

    db.recordAuditEvent({
      userId,
      eventType: 'ACCOUNT_REACTIVATED',
      description: `Reactivated archived account "${acc.name}".`,
    });

    return sendSuccess(res, 200, { account: acc }, `Account "${acc.name}" reactivated.`);
  } catch {
    return sendError(res, 500, 'ACCOUNT_UNARCHIVE_ERROR', 'Failed to reactivate account.');
  }
});

accountsRouter.get('/:id/history', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const accountId = req.params.id;
    const adapter = getDatabaseAdapter();

    let acc = await adapter.getAccountForUser(accountId, userId);
    if (!acc && userId === 'usr-demo-fintech-01') {
      const memAcc = db.accounts.get(accountId);
      if (memAcc && memAcc.userId === userId) acc = memAcc;
    }

    if (!acc) {
      return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Financial account not found or inaccessible.');
    }

    const txs = await loadAuthoritativeAccountTransactions(userId, accountId);
    const reconciliation = computeAccountReconciliation(acc, txs);

    return sendSuccess(res, 200, {
      account: acc,
      reconciliation,
      history: reconciliation.history,
      transactions: txs.slice().reverse(),
      count: txs.length,
    });
  } catch {
    return sendError(res, 500, 'ACCOUNT_HISTORY_ERROR', 'Failed to load account balance history.');
  }
});

accountsRouter.post(
  '/:id/reconcile',
  idempotencyMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const accountId = req.params.id;
      const adapter = getDatabaseAdapter();

      const acc = await adapter.getAccountForUser(accountId, userId);
      if (!acc) {
        return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Financial account not found or inaccessible.');
      }

      const { targetStatementBalance, note } = req.body || {};
      const previousBalance = acc.currentBalance;
      const now = new Date().toISOString();

      // Step 1: Synchronize stored balance to authoritative openingBalance + transactions
      let txs = await loadAuthoritativeAccountTransactions(userId, accountId);
      let recon = computeAccountReconciliation(acc, txs);

      if (!recon.isReconciled) {
        acc.currentBalance = recon.expectedBalance;
        acc.availableBalance = recon.expectedAvailableBalance;
        acc.updatedAt = now;
        await adapter.saveAccount(acc);
        db.accounts.set(acc.id, acc);
      }

      // Step 2: Optional statement adjustment creates a real auditable transaction atomically
      let adjustmentTransaction: Transaction | null = null;
      if (
        targetStatementBalance !== undefined &&
        targetStatementBalance !== null &&
        targetStatementBalance !== ''
      ) {
        if (acc.status === 'CLOSED') {
          return sendError(
            res,
            409,
            'ACCOUNT_ARCHIVED',
            'Cannot post a statement adjustment to an archived account. Reactivate it first.'
          );
        }
        const targetNum = Number(targetStatementBalance);
        if (!Number.isFinite(targetNum) || Math.abs(targetNum) > 1e11) {
          return sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'targetStatementBalance must be a valid finite number.'
          );
        }
        const diffMinor = toMinorUnits(targetNum) - toMinorUnits(acc.currentBalance);
        if (diffMinor !== 0) {
          const adjType: 'INCOME' | 'EXPENSE' = diffMinor > 0 ? 'INCOME' : 'EXPENSE';
          const adjAmount = fromMinorUnits(Math.abs(diffMinor));
          const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
          const todayIso = now.slice(0, 10);
          const desc = note
            ? `Balance Reconciliation Adjustment: ${String(note).trim().slice(0, 120)}`
            : 'Balance Reconciliation Adjustment';

          const canonicalData = {
            id: txId,
            userId,
            date: todayIso,
            amount: adjAmount,
            type: adjType,
            category: 'Other',
            merchant: acc.institution,
          };
          const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
          const { record: onChainRecord } = await blockchainAdapter.appendRecordAtomic({
            eventType: 'TRANSACTION_RECORDED',
            recordId: txId,
            sha256Hash: blockchainHash,
            userId,
          });

          const adjTx: Transaction = {
            id: txId,
            userId,
            accountId: acc.id,
            accountName: acc.name,
            source: 'MANUAL',
            date: todayIso,
            description: desc,
            cleanDescription: desc,
            amount: adjAmount,
            type: adjType,
            category: 'Other',
            paymentMethod: 'Bank Transfer',
            merchant: acc.institution,
            notes: 'Generated via Account Reconciliation workflow',
            aiConfidence: 100,
            blockchainHash,
            blockNumber: onChainRecord.blockNumber,
            blockchainVerified: true,
            createdAt: now,
            updatedAt: now,
          };

          const atomicResult = await adapter.createTransactionAtomic({
            transaction: adjTx,
            account: acc,
            auditEvent: {
              id: 'aud-' + crypto.randomBytes(6).toString('hex'),
              userId,
              eventType: 'ACCOUNT_RECONCILIATION_ADJUSTMENT',
              description: `Posted ${adjType} adjustment of ${adjAmount} ${acc.currency} to reconcile "${acc.name}" to ${roundMoney(targetNum)}.`,
              timestamp: now,
              ipAddress: req.ip || '127.0.0.1',
              userAgent: String(req.headers['user-agent'] || 'Web Client').slice(0, 120),
              blockchainTxId: blockchainHash,
            },
            ledgerRecord: onChainRecord,
          });

          if (atomicResult.updatedBalance !== undefined) {
            acc.currentBalance = atomicResult.updatedBalance;
            acc.availableBalance =
              atomicResult.updatedAvailableBalance ??
              computeAvailableBalance(acc.accountType, acc.currentBalance, acc.creditLimit);
            acc.updatedAt = now;
            db.accounts.set(acc.id, acc);
          }
          db.transactions.set(txId, adjTx);
          adjustmentTransaction = adjTx;

          txs = await loadAuthoritativeAccountTransactions(userId, accountId);
          recon = computeAccountReconciliation(acc, txs);
        }
      }

      db.recordAuditEvent({
        userId,
        eventType: 'ACCOUNT_RECONCILED',
        description: `Reconciled "${acc.name}" (${previousBalance} -> ${acc.currentBalance} ${acc.currency}).`,
      });

      return sendSuccess(
        res,
        200,
        {
          account: acc,
          previousBalance,
          reconciledBalance: acc.currentBalance,
          discrepancyCorrected: fromMinorUnits(
            toMinorUnits(acc.currentBalance) - toMinorUnits(previousBalance)
          ),
          adjustmentTransaction,
          reconciliation: recon,
        },
        'Account balance reconciled against authoritative ledger records.'
      );
    } catch {
      return sendError(res, 500, 'ACCOUNT_RECONCILE_ERROR', 'Failed to reconcile account balance.');
    }
  }
);

accountsRouter.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const accountId = req.params.id;
    const adapter = getDatabaseAdapter();

    let acc = await adapter.getAccountForUser(accountId, userId);
    if (!acc && userId === 'usr-demo-fintech-01') {
      const memAcc = db.accounts.get(accountId);
      if (memAcc && memAcc.userId === userId) acc = memAcc;
    }

    if (!acc) {
      return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Financial account not found or inaccessible.');
    }

    const force = req.query.force === 'true' || req.body?.force === true;

    let deletedTransactionsCount = 0;
    try {
      const delRes = await adapter.deleteAccountAtomic(accountId, userId, force);
      deletedTransactionsCount = delRes.deletedTransactionsCount;
    } catch (delErr: unknown) {
      if ((delErr as { message?: string })?.message === 'ACCOUNT_HAS_DEPENDENT_RECORDS') {
        const txCount = await adapter.getAccountTransactionsCount(accountId, userId);
        return sendError(
          res,
          409,
          'ACCOUNT_HAS_DEPENDENT_RECORDS',
          `Cannot delete account "${acc.name}". It is associated with ${txCount} transaction(s). Archive the account instead, or pass ?force=true to delete dependent records.`
        );
      }
      throw delErr;
    }

    if (force && deletedTransactionsCount > 0) {
      for (const [id, tx] of db.transactions.entries()) {
        if (tx.accountId === accountId && tx.userId === userId) {
          db.transactions.delete(id);
        }
      }
    }

    db.accounts.delete(accountId);

    db.recordAuditEvent({
      userId,
      eventType: 'ACCOUNT_DELETED',
      description: `Deleted financial account "${acc.name}" (Associated transactions: ${deletedTransactionsCount}, Forced: ${force}).`,
    });

    return sendSuccess(res, 200, { id: accountId }, 'Financial account removed successfully.');
  } catch {
    return sendError(res, 500, 'ACCOUNT_DELETE_ERROR', 'Failed to delete account.');
  }
});

accountsRouter.get('/:id/transactions', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const accountId = req.params.id;
    const adapter = getDatabaseAdapter();

    let acc = await adapter.getAccountForUser(accountId, userId);
    if (!acc && userId === 'usr-demo-fintech-01') {
      const memAcc = db.accounts.get(accountId);
      if (memAcc && memAcc.userId === userId) acc = memAcc;
    }

    if (!acc) {
      return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Financial account not found or inaccessible.');
    }

    const txs = await loadAuthoritativeAccountTransactions(userId, accountId);
    const reconciliation = computeAccountReconciliation(acc, txs);

    return sendSuccess(res, 200, {
      transactions: txs.slice().reverse(),
      count: txs.length,
      reconciliation,
      history: reconciliation.history,
    });
  } catch {
    return sendError(res, 500, 'ACCOUNT_TX_FETCH_ERROR', 'Failed to retrieve account transactions.');
  }
});
