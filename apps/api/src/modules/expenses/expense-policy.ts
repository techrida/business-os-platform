// Expense policy (P7 unit H14): the receipt rule of each category and the dated spending limits. evaluatePolicy is
// pure; ExpensePolicyService loads its inputs. Money is compared with Dec, never as numbers.
import {
  EXPENSE_POLICY_FLAGS,
  type ExpenseLimitBasis,
  type ExpenseLimitBreachAction,
  type ExpensePolicyFlag,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { bsMonthKey } from './expenses.rules';

export interface PolicyLine {
  /** The line id, or `new-<index>` before insert. */
  key: string;
  lineNo: number;
  expenseDate: string;
  categoryId: string;
  /** The line's project, else the claim's. */
  projectId: string | null;
  amountNpr: string;
  /** At least one receipt document id (at submit: at least one clean receipt). */
  hasReceipt: boolean;
}
export interface PolicyCategory {
  id: string;
  receiptRequired: boolean;
  receiptExemptBelowNpr: string | null;
}
export interface PolicyLimit {
  id: string;
  categoryId: string | null;
  roleKey: string | null;
  departmentId: string | null;
  projectId: string | null;
  basis: ExpenseLimitBasis;
  limitNpr: string;
  onBreach: ExpenseLimitBreachAction;
  effectiveFrom: string;
  effectiveTo: string | null;
}
/** `roleKeys: null` matches only limits with no role. */
export interface PolicySubject {
  roleKeys: readonly string[] | null;
  departmentId: string | null;
}
/** A line of the employee's other counted claims. `projectId` is the line's project, else its claim's. */
export interface PriorLine {
  expenseDate: string;
  categoryId: string;
  projectId: string | null;
  amountNpr: string;
}
export type PriorSpend = readonly PriorLine[];
export interface PolicyResult {
  /** By PolicyLine.key, in EXPENSE_POLICY_FLAGS order, no repeats. */
  flags: Map<string, ExpensePolicyFlag[]>;
  overPolicy: boolean;
  /** Line numbers, ascending. */
  receiptMissing: number[];
  /** Line numbers, ascending. */
  overLimitBlock: number[];
}

/** The fields a limit tests on a spend, current or prior. Role and department come from the subject. */
interface Spend {
  expenseDate: string;
  categoryId: string;
  projectId: string | null;
}

function inForce(limit: PolicyLimit, day: string): boolean {
  return limit.effectiveFrom <= day && (limit.effectiveTo === null || limit.effectiveTo >= day);
}

function matchesSpend(limit: PolicyLimit, spend: Spend): boolean {
  return (
    inForce(limit, spend.expenseDate) &&
    (limit.categoryId === null || limit.categoryId === spend.categoryId) &&
    (limit.projectId === null || limit.projectId === spend.projectId)
  );
}

function matchesSubject(limit: PolicyLimit, subject: PolicySubject): boolean {
  return (
    (limit.roleKey === null ||
      (subject.roleKeys !== null && subject.roleKeys.includes(limit.roleKey))) &&
    (limit.departmentId === null || limit.departmentId === subject.departmentId)
  );
}

/** Whether `other` falls in the same bucket as `line` for the limit's basis (per_claim: every line). */
function sameBucket(basis: ExpenseLimitBasis, line: Spend, other: Spend): boolean {
  if (basis === 'per_day') return other.expenseDate === line.expenseDate;
  if (basis === 'per_month') return bsMonthKey(other.expenseDate) === bsMonthKey(line.expenseDate);
  return true;
}

function needsReceipt(category: PolicyCategory | undefined, amountNpr: string): boolean {
  if (category === undefined || !category.receiptRequired) return false;
  return !(
    category.receiptExemptBelowNpr !== null && new Dec(amountNpr).lt(category.receiptExemptBelowNpr)
  );
}

/** Pure. */
export function evaluatePolicy(
  lines: readonly PolicyLine[],
  categories: ReadonlyMap<string, PolicyCategory>,
  limits: readonly PolicyLimit[],
  subject: PolicySubject,
  prior: PriorSpend,
): PolicyResult {
  const found = new Map<string, Set<ExpensePolicyFlag>>(lines.map((l) => [l.key, new Set()]));
  const receiptMissing = new Set<number>();
  const overLimitBlock = new Set<number>();

  for (const line of lines) {
    if (needsReceipt(categories.get(line.categoryId), line.amountNpr) && !line.hasReceipt) {
      found.get(line.key)?.add('receipt_missing');
      receiptMissing.add(line.lineNo);
    }
  }

  for (const limit of limits) {
    if (!matchesSubject(limit, subject)) continue;
    const matched = lines.filter((l) => matchesSpend(limit, l));
    const counted = limit.basis === 'per_claim' ? [] : prior.filter((p) => matchesSpend(limit, p));
    for (const line of matched) {
      const total = [...matched, ...counted]
        .filter((other) => sameBucket(limit.basis, line, other))
        .reduce((sum, other) => sum.plus(other.amountNpr), new Dec(0));
      if (!total.gt(limit.limitNpr)) continue;
      if (limit.onBreach === 'block') {
        found.get(line.key)?.add('over_limit_block');
        overLimitBlock.add(line.lineNo);
      } else {
        found.get(line.key)?.add('over_limit_escalate');
      }
    }
  }

  const flags = new Map<string, ExpensePolicyFlag[]>();
  for (const [key, set] of found)
    flags.set(
      key,
      EXPENSE_POLICY_FLAGS.filter((f) => set.has(f)),
    );
  const ascending = (values: Set<number>) => [...values].sort((a, b) => a - b);
  return {
    flags,
    overPolicy: [...found.values()].some((set) => set.has('over_limit_escalate')),
    receiptMissing: ascending(receiptMissing),
    overLimitBlock: ascending(overLimitBlock),
  };
}

/** The claim fields the service needs. `projectId` is the claim's project after the save being checked. */
export interface PolicyClaim {
  id: string;
  employeeId: string;
  projectId: string | null;
}

@Injectable()
export class ExpensePolicyService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Loads the categories, the limits in force on any line's date, the employee's effective role keys and department,
   * and the employee's counted spend on other claims in the lines' BS months; then evaluatePolicy. Runs in the
   * caller's transaction, so it never opens one and stays worker-safe.
   */
  evaluate(
    _tx: DbTransaction,
    _scope: TxScope,
    _claim: PolicyClaim,
    _lines: readonly PolicyLine[],
  ): Promise<PolicyResult> {
    throw new Error('not implemented');
  }
}
