import { describe, expect, it } from 'vitest';

import {
  buildPayrollReport,
  type PayrollReportComponent,
  type PayrollReportSlip,
} from './payroll-reports';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const components: PayrollReportComponent[] = [
  { id: id(1), code: 'BASIC', name: 'Basic', kind: 'earning', tags: [], sort: 10 },
  { id: id(2), code: 'SSF_EE', name: 'SSF employee', kind: 'deduction', tags: ['ssf'], sort: 20 },
  {
    id: id(3),
    code: 'SSF_ER',
    name: 'SSF employer',
    kind: 'employer_contribution',
    tags: ['ssf'],
    sort: 30,
  },
  { id: id(4), code: 'TDS', name: 'TDS', kind: 'deduction', tags: ['tds'], sort: 40 },
  { id: id(5), code: 'ADV_REC', name: 'Advance recovery', kind: 'recovery', tags: [], sort: 50 },
];

const slips: PayrollReportSlip[] = [
  {
    payslipId: id(101),
    employeeName: 'Alpha Rao',
    employeeCode: 'E-001',
    gross: '55000.00',
    deductions: '10000.00',
    net: '45000.00',
    lines: [
      { componentId: id(1), amount: '55000.00' },
      { componentId: id(2), amount: '5000.00' },
      { componentId: id(3), amount: '2000.00' },
      { componentId: id(4), amount: '1000.00' },
      { componentId: id(5), amount: '4000.00' },
    ],
    bankLast4: '1111',
    paidPayoutNumber: null,
  },
  {
    payslipId: id(102),
    employeeName: 'Beta Shah',
    employeeCode: 'E-002',
    gross: '33000.00',
    deductions: '3000.00',
    net: '30000.00',
    lines: [
      { componentId: id(1), amount: '33000.00' },
      { componentId: id(2), amount: '3000.00' },
      { componentId: id(3), amount: '1200.00' },
    ],
    bankLast4: '2222',
    paidPayoutNumber: 'PV-2083-00001',
  },
];

describe('payroll reports builder', () => {
  it('R1 report columns follow component tags', () => {
    const ssf = buildPayrollReport('ssf_contribution', {
      isExample: true,
      components,
      slips,
    });
    expect(ssf.columns.map((c) => c.key)).toEqual([
      'employee',
      'employeeCode',
      'gross',
      'c_SSF_EE',
      'c_SSF_ER',
      'total',
    ]);
    expect(ssf.rows).toHaveLength(2);
    expect(ssf.totals).toEqual({
      gross: '88000.00',
      c_SSF_EE: '8000.00',
      c_SSF_ER: '3200.00',
      total: '11200.00',
    });
    expect(ssf.isExample).toBe(true);

    const tds = buildPayrollReport('tds_on_salary', {
      isExample: false,
      components,
      slips,
    });
    expect(tds.rows).toHaveLength(1);
    expect(tds.rows[0]).toMatchObject({ employee: 'Alpha Rao', c_TDS: '1000.00', total: '1000.00' });

    const cit = buildPayrollReport('cit_contribution', {
      isExample: false,
      components,
      slips,
    });
    expect(cit.columns.map((c) => c.key)).toEqual([
      'employee',
      'employeeCode',
      'gross',
      'total',
    ]);
    expect(cit.rows).toEqual([]);

    const register = buildPayrollReport('payroll_register', {
      isExample: false,
      components,
      slips,
    });
    expect(register.columns.map((c) => c.key)).toEqual([
      'employee',
      'employeeCode',
      'c_BASIC',
      'c_SSF_EE',
      'c_SSF_ER',
      'c_TDS',
      'c_ADV_REC',
      'gross',
      'deductions',
      'net',
    ]);

    const bank = buildPayrollReport('net_pay_bank_list', {
      isExample: false,
      components,
      slips,
    });
    expect(bank.rows[0]).toMatchObject({
      employee: 'Alpha Rao',
      bankLast4: '1111',
      paidBy: '',
      net: '45000.00',
    });
    expect(bank.rows[1]).toMatchObject({ paidBy: 'PV-2083-00001' });

    const tagged = components.map((c) =>
      c.code === 'BASIC' ? { ...c, tags: ['cit'] } : c,
    );
    const citTagged = buildPayrollReport('cit_contribution', {
      isExample: false,
      components: tagged,
      slips,
    });
    expect(citTagged.columns.map((c) => c.key)).toEqual([
      'employee',
      'employeeCode',
      'gross',
      'c_BASIC',
      'total',
    ]);
    expect(citTagged.rows).toHaveLength(2);
  });
});
