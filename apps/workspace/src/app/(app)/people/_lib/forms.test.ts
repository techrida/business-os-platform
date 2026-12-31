import { describe, expect, it } from 'vitest';

import {
  parseBankAccountForm,
  parseEmployeeForm,
  parseExitForm,
  parseManagerForm,
  parsePositionForm,
} from './forms';

describe('People form parsers', () => {
  it('parses employee, exit, manager and bank forms through their contract schemas', () => {
    const employee = new FormData();
    employee.set('employeeNo', 'E-1');
    employee.set('legalName', 'Anita Break');
    employee.set('preferredName', '');
    employee.set('workEmail', 'anita@example.test');
    employee.set('workPhone', '');
    employee.set('employmentType', 'permanent');
    employee.set('joinDate', '2026-12-14');
    employee.set('probationEndDate', '');
    expect(parseEmployeeForm(employee)).toMatchObject({
      ok: true,
      data: { employeeNo: 'E-1', preferredName: null, workPhone: null },
    });

    const exit = new FormData();
    exit.set('expectedVersion', '3');
    exit.set('exitDate', '2026-12-14');
    exit.set('exitReason', 'Moving abroad');
    expect(parseExitForm(exit)).toMatchObject({ ok: true, data: { expectedVersion: 3 } });

    const manager = new FormData();
    manager.set('managerEmployeeId', '00000000-0000-4000-8000-000000000002');
    manager.set('effectiveFrom', '2026-12-14');
    expect(parseManagerForm(manager)).toMatchObject({
      ok: true,
      data: { kind: 'functional' },
    });

    const position = new FormData();
    position.set('positionId', '00000000-0000-4000-8000-000000000003');
    position.set('effectiveFrom', '2026-12-14');
    position.set('isPrimary', 'on');
    expect(parsePositionForm(position)).toMatchObject({ ok: true, data: { isPrimary: true } });

    const bank = new FormData();
    bank.set('bankName', 'Bank');
    bank.set('accountName', 'Anita Break');
    bank.set('accountNumber', '123456');
    bank.set('isPrimary', 'on');
    expect(parseBankAccountForm(bank)).toMatchObject({
      ok: true,
      data: { isPrimary: true },
    });
  });

  it('maps required field errors to the People copy', () => {
    const form = new FormData();
    form.set('employeeNo', '');
    form.set('legalName', '');
    form.set('employmentType', '');
    const result = parseEmployeeForm(form);
    expect(result).toMatchObject({
      ok: false,
      errors: {
        legalName: 'Enter the legal name.',
        employmentType: 'Choose the employment type.',
      },
    });
    expect(result.ok === false && result.errors.employeeNo).toBeUndefined();

    const blankNumber = new FormData();
    blankNumber.set('employeeNo', '');
    blankNumber.set('legalName', 'Anita Break');
    blankNumber.set('employmentType', 'permanent');
    expect(parseEmployeeForm(blankNumber).ok).toBe(true);

    const exit = new FormData();
    exit.set('expectedVersion', '3');
    exit.set('exitDate', '');
    exit.set('exitReason', '');
    expect(parseExitForm(exit)).toMatchObject({
      ok: false,
      errors: { exitReason: 'Enter the reason.' },
    });

    const bank = new FormData();
    bank.set('bankName', '');
    bank.set('accountName', '');
    bank.set('accountNumber', '12');
    bank.set('isPrimary', '');
    expect(parseBankAccountForm(bank)).toMatchObject({
      ok: false,
      errors: { accountNumber: 'Enter the account number.' },
    });
  });
});
