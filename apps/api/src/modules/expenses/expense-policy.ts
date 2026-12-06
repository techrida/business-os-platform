// Expense policy (P7 unit H14): the receipt rule of each category and the dated spending limits. evaluatePolicy is
// pure; ExpensePolicyService loads its inputs. Money is compared with Dec, never as numbers.
import {
  type ExpenseLimitBasis,
  type ExpenseLimitBreachAction,
  type ExpensePolicyFlag,
} from '@bos/contracts';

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

/** Pure. */
export function evaluatePolicy(
  _lines: readonly PolicyLine[],
  _categories: ReadonlyMap<string, PolicyCategory>,
  _limits: readonly PolicyLimit[],
  _subject: PolicySubject,
  _prior: PriorSpend,
): PolicyResult {
  throw new Error('not implemented');
}
