import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.DATABASE_URL?.trim();
const isPostgresConfigured = Boolean(
  dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))
);

describe.skipIf(!isPostgresConfigured)(
  'Phase 13 — Debt, Loans, Amortization & Atomic Repayment Reconciliation (PostgreSQL)',
  () => {
    let app: typeof import('../../server.js').app;
    let closeDatabase: typeof import('../../server/db/index.js').closeDatabase;

    beforeAll(async () => {
      const dbMod = await import('../../server/db/index.js');
      closeDatabase = dbMod.closeDatabase;
      await dbMod.initDatabase();
      const serverMod = await import('../../server.js');
      app = serverMod.app;
    });

    afterAll(async () => {
      await closeDatabase?.();
    });

    async function registerUser(prefix: string) {
      const email = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@cipherledger.test`;
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: `${prefix} User`,
          email,
          password: 'LoanVault!2026',
          currency: 'USD',
        });
      expect(res.status).toBe(201);
      return { token: res.body.token as string, userId: res.body.user.id as string };
    }

    async function createAccount(token: string, name: string, openingBalance: number) {
      const res = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name,
          institution: 'Meridian Bank',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance,
        });
      expect(res.status).toBe(201);
      return res.body.account as { id: string; currentBalance: number };
    }

    it('enforces valid rates, 0% APR & variable-rate schedules, prepayment previews, atomic repayments, early payoff closure, and IDOR isolation', async () => {
      const userA = await registerUser('loanA');
      const userB = await registerUser('loanB');

      const checking = await createAccount(userA.token, 'Operating Checking', 50000);
      const archivedAcc = await createAccount(userA.token, 'Archived Savings', 2000);

      // Archive second account
      const archiveRes = await request(app)
        .post(`/api/accounts/${archivedAcc.id}/archive`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(archiveRes.status).toBe(200);

      // 1. Reject invalid APR & tenure
      const negRateRes = await request(app)
        .post('/api/loans')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          lender: 'Test Bank',
          loanName: 'Invalid Negative Rate',
          principal: 10000,
          outstandingBalance: 10000,
          interestRate: -1.5,
          tenureMonths: 24,
        });
      expect(negRateRes.status).toBe(400);

      const overRateRes = await request(app)
        .post('/api/loans')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          lender: 'Test Bank',
          loanName: 'Invalid Excessive Rate',
          principal: 10000,
          outstandingBalance: 10000,
          interestRate: 120,
          tenureMonths: 24,
        });
      expect(overRateRes.status).toBe(400);

      const badTenureRes = await request(app)
        .post('/api/loans')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          lender: 'Test Bank',
          loanName: 'Invalid Tenure',
          principal: 10000,
          outstandingBalance: 10000,
          interestRate: 8,
          tenureMonths: 0,
        });
      expect(badTenureRes.status).toBe(400);

      // 2. Zero-interest (0% APR) loan with auto-calculated EMI
      const zeroLoanRes = await request(app)
        .post('/api/loans')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', `loan-zero-${Date.now()}`)
        .send({
          lender: 'Appliance Finance',
          loanName: 'Zero-APR Equipment Plan',
          loanType: 'OTHER',
          rateType: 'FIXED',
          principal: 1000,
          outstandingBalance: 1000,
          interestRate: 0,
          tenureMonths: 3,
          dueDate: '2026-06-05',
        });
      expect(zeroLoanRes.status).toBe(201);
      const zeroLoan = zeroLoanRes.body.loan;
      expect(zeroLoan.interestRate).toBe(0);
      expect(zeroLoan.emi).toBe(333.33);
      expect(zeroLoan.rateType).toBe('FIXED');

      // Verify amortization schedule for 0% loan reconciles final cent cleanly
      const zeroSchedRes = await request(app)
        .get(`/api/loans/${zeroLoan.id}/amortization`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(zeroSchedRes.status).toBe(200);
      expect(zeroSchedRes.body.amortization.totalInterest).toBe(0);
      expect(zeroSchedRes.body.amortization.totalPrincipal).toBe(1000);
      expect(zeroSchedRes.body.amortization.schedule).toHaveLength(3);
      expect(zeroSchedRes.body.amortization.schedule[2].payment).toBe(333.34);
      expect(zeroSchedRes.body.amortization.schedule[2].closingBalance).toBe(0);

      // 3. Variable-rate loan
      const varLoanRes = await request(app)
        .post('/api/loans')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          lender: 'Meridian Mortgage',
          loanName: 'Floating Rate Auto Facility',
          loanType: 'VEHICLE_LOAN',
          rateType: 'VARIABLE',
          principal: 10000,
          outstandingBalance: 10000,
          interestRate: 12,
          tenureMonths: 12,
          dueDate: '2026-06-15',
        });
      expect(varLoanRes.status).toBe(201);
      const varLoan = varLoanRes.body.loan;
      expect(varLoan.rateType).toBe('VARIABLE');
      expect(varLoan.loanType).toBe('VEHICLE_LOAN');
      expect(varLoan.emi).toBe(888.49);

      // Before income recorded: DTI must be null (never fabricated 120,000!)
      const summaryBeforeIncome = await request(app)
        .get('/api/loans')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(summaryBeforeIncome.status).toBe(200);
      expect(summaryBeforeIncome.body.summary.debtToIncomeRatio).toBeNull();
      expect(summaryBeforeIncome.body.summary.estimatedMonthlyIncome).toBeNull();
      expect(summaryBeforeIncome.body.summary.lenderDisclaimer).toContain('Estimated repayment');

      // Record real monthly income transaction -> DTI calculates authentically
      const incomeRes = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          accountId: checking.id,
          date: '2026-05-01',
          description: 'Monthly Payroll',
          amount: 10000,
          type: 'INCOME',
          category: 'Salary',
          paymentMethod: 'Bank Transfer',
          merchant: 'Employer Corp',
        });
      expect(incomeRes.status).toBe(201);

      const summaryAfterIncome = await request(app)
        .get('/api/loans')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(summaryAfterIncome.status).toBe(200);
      expect(summaryAfterIncome.body.summary.estimatedMonthlyIncome).toBe(10000);
      // Total monthly EMI = 333.33 + 888.49 = 1221.82 -> 12.2% DTI
      expect(summaryAfterIncome.body.summary.debtToIncomeRatio).toBe(12.2);

      // 4. Prepayment preview on variable-rate loan
      const prepayRes = await request(app)
        .post(`/api/loans/${varLoan.id}/prepayment-preview`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          extraLumpSum: 2000,
          extraMonthlyPayment: 200,
        });
      expect(prepayRes.status).toBe(200);
      expect(prepayRes.body.simulation.rateType).toBe('VARIABLE');
      expect(prepayRes.body.simulation.monthsSaved).toBeGreaterThan(0);
      expect(prepayRes.body.simulation.interestSaved).toBeGreaterThan(0);

      // 5. Amortized installment partial payment on variable loan (100 interest + 900 principal)
      // Checking balance is 50000 + 10000 (salary) = 60000 before payment
      const amortizedPayRes = await request(app)
        .post(`/api/loans/${varLoan.id}/payment`)
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', `loan-amort-pay-${Date.now()}`)
        .send({
          paymentAmount: 1000,
          accountId: checking.id,
          paymentMode: 'AMORTIZED_INSTALLMENT',
          notes: 'May scheduled installment',
        });
      expect(amortizedPayRes.status).toBe(200);
      expect(amortizedPayRes.body.allocation.interestComponent).toBe(100);
      expect(amortizedPayRes.body.allocation.principalComponent).toBe(900);
      expect(amortizedPayRes.body.loan.outstandingBalance).toBe(9100);
      expect(amortizedPayRes.body.loan.remainingMonths).toBe(11);
      expect(amortizedPayRes.body.updatedAccountBalance).toBe(59000);

      // 6. Overpayment rejected cleanly (400)
      const overpayRes = await request(app)
        .post(`/api/loans/${varLoan.id}/payment`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          paymentAmount: 12000,
          accountId: checking.id,
          paymentMode: 'AMORTIZED_INSTALLMENT',
        });
      expect(overpayRes.status).toBe(400);
      expect(overpayRes.body.code).toBe('OVERPAYMENT_EXCEEDS_BALANCE');

      // 7. Archived account rejected cleanly (409)
      const archivedPayRes = await request(app)
        .post(`/api/loans/${varLoan.id}/payment`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          paymentAmount: 500,
          accountId: archivedAcc.id,
          paymentMode: 'PRINCIPAL_REDUCTION',
        });
      expect(archivedPayRes.status).toBe(409);
      expect(archivedPayRes.body.code).toBe('ACCOUNT_ARCHIVED');

      // 8. Early full payoff on 0% loan -> closes automatically & blocks duplicate payoff
      const payoffRes = await request(app)
        .post(`/api/loans/${zeroLoan.id}/payment`)
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', `loan-payoff-${Date.now()}`)
        .send({
          paymentAmount: 1000,
          accountId: checking.id,
          paymentMode: 'PRINCIPAL_REDUCTION',
        });
      expect(payoffRes.status).toBe(200);
      expect(payoffRes.body.loan.outstandingBalance).toBe(0);
      expect(payoffRes.body.loan.remainingMonths).toBe(0);
      expect(payoffRes.body.loan.status).toBe('CLOSED');
      expect(payoffRes.body.allocation.isFullPayoff).toBe(true);
      expect(payoffRes.body.updatedAccountBalance).toBe(58000);

      // Duplicate payment on now-closed loan -> 409 LOAN_ALREADY_CLOSED
      const closedPayRes = await request(app)
        .post(`/api/loans/${zeroLoan.id}/payment`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          paymentAmount: 100,
          accountId: checking.id,
        });
      expect(closedPayRes.status).toBe(409);
      expect(closedPayRes.body.code).toBe('LOAN_ALREADY_CLOSED');

      // 9. Cross-user IDOR isolation across all loan endpoints
      const idorGet = await request(app)
        .get(`/api/loans/${varLoan.id}`)
        .set('Authorization', `Bearer ${userB.token}`);
      expect(idorGet.status).toBe(404);

      const idorSched = await request(app)
        .get(`/api/loans/${varLoan.id}/amortization`)
        .set('Authorization', `Bearer ${userB.token}`);
      expect(idorSched.status).toBe(404);

      const idorPrepay = await request(app)
        .post(`/api/loans/${varLoan.id}/prepayment-preview`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ extraLumpSum: 500 });
      expect(idorPrepay.status).toBe(404);

      const idorPay = await request(app)
        .post(`/api/loans/${varLoan.id}/payment`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ paymentAmount: 100 });
      expect(idorPay.status).toBe(404);
    });
  }
);
