// Payroll calculation queue (P7 unit F30). names/finance/keys.md:449-450.
export const PAYROLL_QUEUE = 'payroll';
export const PAYROLL_CALCULATE_JOB = 'payroll.calculate';
/** One job per run at a time; bullmq refuses ':' in a custom id. */
export const payrollCalculateJobId = (runId: string): string => `${PAYROLL_CALCULATE_JOB}-${runId}`;
export interface PayrollCalculateJob {
  tenantId: string;
  organizationId: string;
  payrollRunId: string;
  actorId: string;
}
