import type { PostingEventV2 } from '@bos/contracts';
import type { PayoutLineRow, PayoutRow } from '@bos/db';

export const SALARY_COMPONENT_KEY = 'salary';
export const SALARY_PROOF_OWNER_TYPE = 'salary_payout';
/** Test clock for the branch and the service. */
export const PAYROLL_OUTPUTS_CLOCK = Symbol('PAYROLL_OUTPUTS_CLOCK');

export function assertSalaryLines(payout: PayoutRow, lines: readonly PayoutLineRow[]): void {
  void payout;
  void lines;
  throw new Error('not implemented');
}

export function salaryPostingEvent(
  payout: PayoutRow,
  lines: readonly PayoutLineRow[],
): PostingEventV2 {
  void payout;
  void lines;
  throw new Error('not implemented');
}

export function salaryReversalEvent(payout: PayoutRow, today: string): PostingEventV2 {
  void payout;
  void today;
  throw new Error('not implemented');
}

export function salaryLineLabel(periodName: string): string {
  void periodName;
  throw new Error('not implemented');
}
