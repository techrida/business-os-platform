import {
  PAYROLL_REPORT_TAGS,
  PAYROLL_REPORT_TITLES,
  type PayrollReportColumn,
  type PayrollReportDto,
  type PayrollReportKey,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';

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

const FIXED_COLUMNS: readonly PayrollReportColumn[] = [
  { key: 'employee', label: 'Employee', kind: 'text' },
  { key: 'employeeCode', label: 'Employee code', kind: 'text' },
];

const componentKey = (code: string) => `c_${code}`;
const sum = (values: readonly string[]) =>
  values.reduce((total, value) => total.plus(new Dec(value)), new Dec(0)).toFixed(2);

export function buildPayrollReport(
  key: PayrollReportKey,
  input: PayrollReportInput,
): PayrollReportDto {
  const ordered = [...input.components].sort(
    (a, b) => a.sort - b.sort || a.code.localeCompare(b.code),
  );
  const slips = [...input.slips].sort(
    (a, b) =>
      a.employeeName.localeCompare(b.employeeName) || a.employeeCode.localeCompare(b.employeeCode),
  );
  const componentColumns: PayrollReportColumn[] = ordered.map((component) => ({
    key: componentKey(component.code),
    label: component.name,
    kind: 'money',
  }));
  const amountOf = (slip: PayrollReportSlip, componentId: string): string =>
    slip.lines.find((line) => line.componentId === componentId)?.amount ?? '0.00';

  let columns: PayrollReportColumn[];
  const rows: Record<string, string>[] = [];

  if (key === 'payroll_register') {
    columns = [
      ...FIXED_COLUMNS,
      ...componentColumns,
      { key: 'gross', label: 'Gross', kind: 'money' },
      { key: 'deductions', label: 'Deductions', kind: 'money' },
      { key: 'net', label: 'Net pay', kind: 'money' },
    ];
    for (const slip of slips) {
      const row: Record<string, string> = {
        employee: slip.employeeName,
        employeeCode: slip.employeeCode,
        gross: slip.gross,
        deductions: slip.deductions,
        net: slip.net,
      };
      for (const component of ordered) {
        row[componentKey(component.code)] = amountOf(slip, component.id);
      }
      rows.push(row);
    }
  } else if (key === 'net_pay_bank_list') {
    columns = [
      ...FIXED_COLUMNS,
      { key: 'bankLast4', label: 'Account (last 4)', kind: 'text' },
      { key: 'net', label: 'Net pay', kind: 'money' },
      { key: 'paidBy', label: 'Paid by', kind: 'text' },
    ];
    for (const slip of slips) {
      if (new Dec(slip.net).lte(0)) continue;
      rows.push({
        employee: slip.employeeName,
        employeeCode: slip.employeeCode,
        bankLast4: slip.bankLast4 ?? '',
        net: slip.net,
        paidBy: slip.paidPayoutNumber ?? '',
      });
    }
  } else {
    const tag = PAYROLL_REPORT_TAGS[key];
    const tagged = ordered.filter((component) => component.tags.includes(tag));
    columns = [
      ...FIXED_COLUMNS,
      { key: 'gross', label: 'Gross', kind: 'money' },
      ...tagged.map((component) => ({
        key: componentKey(component.code),
        label: component.name,
        kind: 'money' as const,
      })),
      { key: 'total', label: 'Total', kind: 'money' },
    ];
    if (tagged.length > 0) {
      for (const slip of slips) {
        const amounts = tagged.map((component) => amountOf(slip, component.id));
        if (amounts.every((amount) => new Dec(amount).isZero())) continue;
        const row: Record<string, string> = {
          employee: slip.employeeName,
          employeeCode: slip.employeeCode,
          gross: slip.gross,
          total: sum(amounts),
        };
        tagged.forEach((component, index) => {
          row[componentKey(component.code)] = amounts[index]!;
        });
        rows.push(row);
      }
    }
  }

  const totals: Record<string, string> = {};
  for (const column of columns) {
    if (column.kind !== 'money') continue;
    totals[column.key] = sum(rows.map((row) => row[column.key] ?? '0.00'));
  }

  return {
    key,
    title: PAYROLL_REPORT_TITLES[key],
    isExample: input.isExample,
    columns,
    rows,
    totals,
  };
}
