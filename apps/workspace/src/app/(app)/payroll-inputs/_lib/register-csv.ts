import type { PayrollRegisterDetailDto } from '@bos/contracts';

import { lineKindLabel } from '@/components/people/labels/payroll-inputs';
import { csvDocument } from '@/lib/csv';

export function registerCsv(register: PayrollRegisterDetailDto): string {
  const header = [
    'Employee number',
    'Employee',
    'Item',
    'Quantity',
    'Unit',
    'Amount (NPR)',
    'Source',
  ];
  const rows = register.lines.map((line) => [
    line.employee.employeeNo,
    line.employee.displayName,
    lineKindLabel(line.kind),
    line.quantity ?? '',
    line.unit === 'npr' ? '' : line.unit,
    line.amountNpr ?? '',
    line.sourceType,
  ]);
  return csvDocument([header, ...rows]);
}

export function registerCsvName(register: PayrollRegisterDetailDto): string {
  return `payroll-inputs-${register.periodStart}-v${register.versionNo}.csv`;
}
