import type { PayrollInputLineDto, PayrollRegisterDetailDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { registerCsv, registerCsvName } from './register-csv';

const id = '00000000-0000-4000-8000-000000000001';
const employee = {
  id,
  employeeNo: 'E-001',
  displayName: 'Anita Break',
  userId: '00000000-0000-4000-8000-000000000002',
};
const stamp = '2026-12-16T10:00:00.000Z';

function line(over: Partial<PayrollInputLineDto>): PayrollInputLineDto {
  return {
    id,
    registerId: id,
    employeeId: id,
    kind: 'present_days',
    quantity: '20.00',
    unit: 'days',
    amountNpr: null,
    sourceType: 'attendance_period',
    sourceId: id,
    sourceSnapshot: {},
    note: null,
    createdAt: stamp,
    employee,
    ...over,
  };
}

describe('register CSV', () => {
  it('F2 the CSV has a header and one row per line', () => {
    const detail = {
      periodStart: '2026-11-17',
      versionNo: 1,
      lines: [
        line({ kind: 'present_days', quantity: '20.00', unit: 'days', amountNpr: null }),
        line({
          kind: 'advance_recovery',
          quantity: null,
          unit: 'npr',
          amountNpr: '5000.00',
          sourceType: 'expense_payment_handoff',
        }),
      ],
    } as unknown as PayrollRegisterDetailDto;
    const csv = registerCsv(detail);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.startsWith('\uFEFF"Employee number","Employee","Item"')).toBe(true);
    const rows = csv.replace('\uFEFF', '').split('\r\n');
    expect(rows[1]).toContain('"Days present","20.00","days"');
    expect(rows[2]).toContain('"Advance recovery","","","5000.00"');
    expect(registerCsvName(detail)).toBe('payroll-inputs-2026-11-17-v1.csv');
  });
});
