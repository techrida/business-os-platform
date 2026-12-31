// Employee and my-record contracts (P7 unit H02): what the create body refuses, the field groups of the employee DTO,
// the list query, and the empty my-record and work-summary answers.
import { describe, expect, it } from 'vitest';

import {
  CreateEmployeeBodySchema,
  EmployeeDtoSchema,
  ListEmployeesQuerySchema,
} from './employees.js';
import { MY_WORK_TILE_KEYS, MyEmployeeDtoSchema, WorkSummaryDtoSchema } from './me.js';

describe('employee contracts', () => {
  it('C1 the create body refuses what HR must not save', () => {
    const minimal = { employeeNo: 'E-0001', legalName: 'Anita Break', employmentType: 'permanent' };
    expect(CreateEmployeeBodySchema.safeParse(minimal).success).toBe(true);
    // Omitted or blank asks the API to issue the next pattern number.
    expect(
      CreateEmployeeBodySchema.safeParse({
        legalName: 'Anita Break',
        employmentType: 'permanent',
      }).success,
    ).toBe(true);
    expect(
      CreateEmployeeBodySchema.safeParse({
        employeeNo: '',
        legalName: 'Anita Break',
        employmentType: 'permanent',
      }).success,
    ).toBe(true);
    for (const bad of [
      { ...minimal, legalName: ' ' },
      { ...minimal, workEmail: 'x' },
      { ...minimal, employmentType: 'casual' },
      { ...minimal, salary: 100 },
    ]) {
      expect(CreateEmployeeBodySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('C2 an employee DTO parses with the directory group alone and with every group', () => {
    const directory = {
      id: '0b9f6c1e-3d4a-4f6b-9a1c-2e5d7f8a9b01',
      displayName: 'Ani',
      legalName: 'Anita Break',
      preferredName: 'Ani',
      positionTitle: null,
      departmentId: null,
      departmentName: null,
      manager: null,
    };
    const address = {
      line1: 'Ward 4',
      line2: null,
      municipality: 'Lalitpur',
      district: null,
      province: null,
      country: 'NP',
    };
    const everyGroup = {
      ...directory,
      employeeNo: 'E-0001',
      userId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
      workEmail: 'anita@example.test',
      workPhone: null,
      employmentType: 'permanent',
      status: 'active',
      joinDate: '2026-01-05',
      probationEndDate: null,
      confirmedOn: null,
      exitDate: null,
      exitReason: null,
      suspendReason: null,
      recordComplete: false,
      previousEmployeeId: null,
      loginActive: true,
      departmentMismatch: false,
      version: 3,
      updatedAt: '2026-12-01T10:00:00+05:45',
      gender: 'female',
      dateOfBirth: '1990-04-12',
      personalEmail: null,
      personalPhone: null,
      currentAddress: address,
      permanentAddress: null,
      emergencyContact: { name: 'Hari Break', relationship: 'Brother', phone: '9800000000' },
      personalPurgedAt: null,
      identifiers: [
        { kind: 'pan', last4: '6789', purged: false, updatedAt: '2026-12-01T10:00:00+05:45' },
      ],
    };
    expect(EmployeeDtoSchema.parse(directory)).toEqual(directory);
    expect(EmployeeDtoSchema.parse(everyGroup)).toEqual(everyGroup);
    expect(EmployeeDtoSchema.safeParse({ ...everyGroup, status: 'gone' }).success).toBe(false);
  });

  it('C3 the list query reads repeated statuses, the incomplete flag and the default page', () => {
    expect(ListEmployeesQuerySchema.parse({ status: ['active', 'suspended'] }).status).toEqual([
      'active',
      'suspended',
    ]);
    expect(ListEmployeesQuerySchema.parse({ incomplete: 'true' }).incomplete).toBe('true');
    expect(ListEmployeesQuerySchema.safeParse({ incomplete: 'yes' }).success).toBe(false);
    expect(ListEmployeesQuerySchema.parse({})).toMatchObject({ limit: 50, offset: 0 });
  });

  it('C4 my record and the work summary parse with no employee', () => {
    const myRecord = { employee: null, bankAccounts: [], lineManager: null, directReportCount: 0 };
    expect(MyEmployeeDtoSchema.parse(myRecord)).toEqual(myRecord);
    const summary = { employeeId: null, tiles: [], team: null };
    expect(WorkSummaryDtoSchema.parse(summary)).toEqual(summary);
    expect(MY_WORK_TILE_KEYS[0]).toBe('profile');
    expect(MY_WORK_TILE_KEYS).toHaveLength(9);
  });
});
