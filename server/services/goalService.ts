import { fromMinorUnits, toMinorUnits } from '../core/money.js';
import type { FinancialAccount, SavingsGoal } from '../types.js';

export type GoalHealthStatus = 'COMPLETED' | 'ON_TRACK' | 'BEHIND' | 'NO_TARGET_DATE';

export interface EnrichedSavingsGoal extends SavingsGoal {
  progressPercent: number;
  remainingAmount: number;
  isCompleted: boolean;
  status: GoalHealthStatus;
  requiredMonthlyPace: number;
  daysRemaining: number;
}

export interface GoalsPortfolioSummary {
  totalSaved: number;
  totalTarget: number;
  totalRemaining: number;
  overallProgressPercent: number;
  completedCount: number;
  activeCount: number;
  totalMonthlyCommitment: number;
  doubleCountingProtected: true;
  netWorthAccountingNote: string;
  overallocatedAccounts: Array<{
    accountId: string;
    accountName: string;
    accountBalance: number;
    earmarkedTotal: number;
  }>;
}

export function computeGoalProgress(
  goal: SavingsGoal,
  accountNameById: Map<string, string>,
  now: Date = new Date()
): EnrichedSavingsGoal {
  const targetMinor = toMinorUnits(Math.max(0, goal.targetAmount || 0));
  const currentMinor = toMinorUnits(Math.max(0, goal.currentAmount || 0));
  const remainingMinor = Math.max(0, targetMinor - currentMinor);
  const isCompleted = targetMinor > 0 && currentMinor >= targetMinor;
  const progressPercent =
    targetMinor > 0 ? Math.min(100, Math.round((currentMinor / targetMinor) * 100)) : 0;

  let daysRemaining = 0;
  let requiredMonthlyPace = 0;
  let status: GoalHealthStatus = 'NO_TARGET_DATE';
  let estimatedCompletionDate = goal.estimatedCompletionDate || goal.targetDate || '';

  if (isCompleted) {
    status = 'COMPLETED';
    daysRemaining = 0;
    requiredMonthlyPace = 0;
  } else if (goal.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(goal.targetDate)) {
    const targetDt = new Date(`${goal.targetDate}T00:00:00Z`);
    const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    daysRemaining = Math.max(
      0,
      Math.ceil((targetDt.getTime() - todayUtc.getTime()) / (24 * 60 * 60 * 1000))
    );
    const monthsLeft = Math.max(1, daysRemaining / 30.4375);
    requiredMonthlyPace = fromMinorUnits(Math.ceil(remainingMinor / monthsLeft));

    const plannedMonthlyMinor = toMinorUnits(Math.max(0, goal.monthlyContribution || 0));
    if (daysRemaining === 0 && remainingMinor > 0) {
      status = 'BEHIND';
    } else if (plannedMonthlyMinor >= toMinorUnits(requiredMonthlyPace)) {
      status = 'ON_TRACK';
    } else {
      status = 'BEHIND';
    }

    if (plannedMonthlyMinor > 0) {
      const monthsNeeded = Math.ceil(remainingMinor / plannedMonthlyMinor);
      const est = new Date(todayUtc.getTime());
      est.setUTCMonth(est.getUTCMonth() + monthsNeeded);
      estimatedCompletionDate = est.toISOString().split('T')[0];
    }
  }

  return {
    ...goal,
    linkedAccountName: goal.linkedAccountId
      ? accountNameById.get(goal.linkedAccountId) || goal.linkedAccountName
      : undefined,
    estimatedCompletionDate,
    remainingAmount: fromMinorUnits(remainingMinor),
    progressPercent,
    isCompleted,
    status,
    requiredMonthlyPace,
    daysRemaining,
  };
}

/**
 * Computes portfolio-level goal metrics while explicitly preventing double-counting
 * against existing account balances and surfacing any account where earmarked goals
 * exceed the linked account's current liquid balance.
 */
export function computeGoalsPortfolio(
  goals: SavingsGoal[],
  accounts: FinancialAccount[],
  now: Date = new Date()
): { goals: EnrichedSavingsGoal[]; summary: GoalsPortfolioSummary } {
  const accountById = new Map<string, FinancialAccount>();
  const accountNameById = new Map<string, string>();
  for (const acc of accounts) {
    accountById.set(acc.id, acc);
    accountNameById.set(acc.id, acc.name);
  }

  const enriched = goals.map((g) => computeGoalProgress(g, accountNameById, now));

  let totalSavedMinor = 0;
  let totalTargetMinor = 0;
  let totalMonthlyMinor = 0;
  let completedCount = 0;
  const earmarkedMinorByAccount = new Map<string, number>();

  for (const g of enriched) {
    const curMinor = toMinorUnits(Math.max(0, g.currentAmount || 0));
    const tgtMinor = toMinorUnits(Math.max(0, g.targetAmount || 0));
    totalSavedMinor += curMinor;
    totalTargetMinor += tgtMinor;
    totalMonthlyMinor += toMinorUnits(Math.max(0, g.monthlyContribution || 0));
    if (g.isCompleted) completedCount += 1;

    if (g.linkedAccountId) {
      earmarkedMinorByAccount.set(
        g.linkedAccountId,
        (earmarkedMinorByAccount.get(g.linkedAccountId) || 0) + curMinor
      );
    }
  }

  const overallocatedAccounts: GoalsPortfolioSummary['overallocatedAccounts'] = [];
  for (const [accId, earmarkedMinor] of earmarkedMinorByAccount.entries()) {
    const acc = accountById.get(accId);
    if (!acc) continue;
    const accBalMinor = toMinorUnits(acc.currentBalance || 0);
    if (earmarkedMinor > accBalMinor) {
      overallocatedAccounts.push({
        accountId: acc.id,
        accountName: acc.name,
        accountBalance: fromMinorUnits(accBalMinor),
        earmarkedTotal: fromMinorUnits(earmarkedMinor),
      });
    }
  }

  const totalRemainingMinor = Math.max(0, totalTargetMinor - totalSavedMinor);
  const overallProgressPercent =
    totalTargetMinor > 0
      ? Math.min(100, Math.round((totalSavedMinor / totalTargetMinor) * 100))
      : 0;

  return {
    goals: enriched,
    summary: {
      totalSaved: fromMinorUnits(totalSavedMinor),
      totalTarget: fromMinorUnits(totalTargetMinor),
      totalRemaining: fromMinorUnits(totalRemainingMinor),
      overallProgressPercent,
      completedCount,
      activeCount: enriched.length - completedCount,
      totalMonthlyCommitment: fromMinorUnits(totalMonthlyMinor),
      doubleCountingProtected: true,
      netWorthAccountingNote:
        'Savings goals track earmarked targets separately from liquid account balances so Dashboard net worth never double-counts your funds.',
      overallocatedAccounts,
    },
  };
}
