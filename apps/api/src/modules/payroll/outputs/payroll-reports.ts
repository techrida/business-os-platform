import type { PayrollReportDto, PayrollReportKey } from '@bos/contracts';

export interface PayrollReportComponent {
  id: string;
  code: string;
  name: string;
  kind: string;
  tags: readonly string[];
  sort: number;
}
export interface PayrollReportSlip {
  payslipId: string;
  employeeName: string;
  employeeCode: string;
  gross: string;
  deductions: string;
  net: string;
  lines: readonly { componentId: string; amount: string }[];
  bankLast4: string | null;
  paidPayoutNumber: string | null;
}
export interface PayrollReportInput {
  isExample: boolean;
  components: readonly PayrollReportComponent[];
  slips: readonly PayrollReportSlip[];
}

export function buildPayrollReport(
  key: PayrollReportKey,
  input: PayrollReportInput,
): PayrollReportDto {
  void key;
  void input;
  throw new Error('not implemented');
}
