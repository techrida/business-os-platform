import type { PostingEventV2 } from '@bos/contracts';
import type { PayoutLineRow, PayoutRow } from '@bos/db';

export const SALARY_COMPONENT_KEY = 'salary';
export const SALARY_PROOF_OWNER_TYPE = 'salary_payout';
/** Test clock for the branch and the service. */
export const PAYROLL_OUTPUTS_CLOCK = Symbol('PAYROLL_OUTPUTS_CLOCK');

function isSalaryLine(line: PayoutLineRow): boolean {
  return line.sourceKind === 'payslip' && line.payslipId !== null;
}

export function assertSalaryLines(payout: PayoutRow, lines: readonly PayoutLineRow[]): void {
  if (
    payout.payrollRunId === null ||
    lines.length === 0 ||
    lines.some((line) => !isSalaryLine(line))
  ) {
    throw new Error(`salary payout ${payout.id} has a line that is not a payslip`);
  }
}

export function salaryPostingEvent(
  payout: PayoutRow,
  lines: readonly PayoutLineRow[],
): PostingEventV2 {
  const components = [...lines]
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((line) => ({
      key: SALARY_COMPONENT_KEY,
      amount: line.amount,
      amountNpr: line.amount,
      link: { ownerType: 'company_bank_account', ownerId: payout.fromBankAccountId! },
      memo: 'Salary',
    }));
  return {
    eventType: 'finance.employee_payout.confirmed',
    sourceType: 'employee_payout',
    sourceId: payout.id,
    accountingDate: payout.paidOn,
    documentDate: payout.paidOn,
    currency: 'NPR',
    fxRate: '1',
    fxSource: null,
    fxDate: null,
    components,
  };
}

export function salaryReversalEvent(payout: PayoutRow, today: string): PostingEventV2 {
  return {
    eventType: 'finance.employee_payout.reversed',
    sourceType: 'employee_payout',
    sourceId: payout.id,
    accountingDate: today,
    documentDate: payout.paidOn,
    ...(payout.number !== null ? { documentNumber: payout.number } : {}),
    currency: 'NPR',
    fxRate: '1',
    fxSource: null,
    fxDate: null,
    components: [],
    reverses: {
      sourceType: 'employee_payout',
      sourceId: payout.id,
      eventType: 'finance.employee_payout.confirmed',
    },
  };
}

export function salaryLineLabel(periodName: string): string {
  return `Salary ${periodName}`;
}
