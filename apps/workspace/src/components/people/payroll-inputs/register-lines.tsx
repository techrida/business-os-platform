import type { PayrollInputLineDto } from '@bos/contracts';

import { Table, Td, Th } from '@/components/ui/table';

import { nprText } from '../labels/expenses';
import { lineKindLabel } from '../labels/payroll-inputs';

export interface RegisterLinesProps {
  lines: PayrollInputLineDto[];
}

function quantityText(line: PayrollInputLineDto): string {
  if (line.quantity === null) return '';
  if (line.unit === 'days') return `${line.quantity} days`;
  if (line.unit === 'minutes') return `${line.quantity} minutes`;
  return line.quantity;
}

export function RegisterLines({ lines }: RegisterLinesProps): React.JSX.Element {
  const groups: { employee: PayrollInputLineDto['employee']; lines: PayrollInputLineDto[] }[] = [];
  for (const line of lines) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.employee.id === line.employeeId) last.lines.push(line);
    else groups.push({ employee: line.employee, lines: [line] });
  }
  return (
    <section>
      <h2>Lines</h2>
      <Table caption="Payroll input lines" minWidth={720}>
        <thead>
          <tr>
            <Th>Employee</Th>
            <Th>Item</Th>
            <Th>Quantity</Th>
            <Th align="end">Amount (NPR)</Th>
          </tr>
        </thead>
        <tbody>
          {groups.flatMap((group) => [
            <tr key={`group-${group.employee.id}`}>
              <Td colSpan={4}>
                <strong>{group.employee.employeeNo}</strong> {group.employee.displayName}
              </Td>
            </tr>,
            ...group.lines.map((line) => (
              <tr key={line.id}>
                <Td>{''}</Td>
                <Td>{lineKindLabel(line.kind)}</Td>
                <Td>{quantityText(line)}</Td>
                <Td align="end">{line.amountNpr === null ? '' : nprText(line.amountNpr)}</Td>
              </tr>
            )),
          ])}
        </tbody>
      </Table>
    </section>
  );
}
