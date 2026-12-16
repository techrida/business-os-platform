import { Dec } from '@bos/money-rules';
import type { EmployeePayableDto } from '@bos/contracts';

export interface PayableGroup {
  key: string;
  employeeId: string;
  employeeName: string;
  direction: 'pay' | 'collect';
  bankLast4: string | null;
  items: EmployeePayableDto[];
  openTotal: string;
}

export function groupPayables(items: readonly EmployeePayableDto[]): PayableGroup[] {
  const groups = new Map<string, PayableGroup>();
  for (const item of items) {
    const key = `${item.employeeId}:${item.direction}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        key,
        employeeId: item.employeeId,
        employeeName: item.employeeName,
        direction: item.direction,
        bankLast4: item.bankLast4,
        items: [],
        openTotal: '0.00',
      };
      groups.set(key, group);
    }
    group.items.push(item);
    if (item.status === 'open') {
      group.openTotal = new Dec(group.openTotal).plus(item.amountNpr).toFixed(2);
    }
  }
  return [...groups.values()];
}
