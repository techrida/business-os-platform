import 'server-only';

import {
  EmployeeSalaryDtoSchema,
  EmployeeSalaryHistoryDtoSchema,
  PayrollEmployeeRowDtoSchema,
  SalaryStructureDtoSchema,
  type ChangeEmployeeSalaryBody,
  type EmployeeSalaryDto,
  type EmployeeSalaryHistoryDto,
  type PayrollEmployeeListQuery,
  type PayrollEmployeeRowDto,
  type SalaryStructureDto,
  type SaveSalaryStructureBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, callList, jsonInit, listQuery, seg } from '@/lib/api-procurement';

import type { Session } from './session';

const structures = '/v1/payroll/structures';
const employees = '/v1/payroll/employees';

export function listSalaryStructures(session: Session): Promise<SalaryStructureDto[]> {
  return call(session, structures, z.array(SalaryStructureDtoSchema));
}

export function createSalaryStructure(
  session: Session,
  body: SaveSalaryStructureBody,
  idempotencyKey: string,
): Promise<SalaryStructureDto> {
  return call(
    session,
    structures,
    SalaryStructureDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function updateSalaryStructure(
  session: Session,
  id: string,
  body: SaveSalaryStructureBody,
  idempotencyKey: string,
): Promise<SalaryStructureDto> {
  return call(
    session,
    `${structures}/${seg(id)}`,
    SalaryStructureDtoSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

export function listPayrollEmployees(
  session: Session,
  query?: Partial<PayrollEmployeeListQuery>,
): Promise<{ items: PayrollEmployeeRowDto[]; total: number }> {
  return callList(
    session,
    listQuery(employees, {
      q: query?.q,
      hasSalary: query?.hasSalary,
      limit: query?.limit,
      offset: query?.offset,
    }),
    PayrollEmployeeRowDtoSchema,
  );
}

export function getEmployeeSalary(
  session: Session,
  employeeId: string,
): Promise<EmployeeSalaryHistoryDto> {
  return call(session, `${employees}/${seg(employeeId)}/salary`, EmployeeSalaryHistoryDtoSchema);
}

export function changeEmployeeSalary(
  session: Session,
  employeeId: string,
  body: ChangeEmployeeSalaryBody,
  idempotencyKey: string,
): Promise<EmployeeSalaryDto> {
  return call(
    session,
    `${employees}/${seg(employeeId)}/salary`,
    EmployeeSalaryDtoSchema,
    jsonInit('PUT', body, idempotencyKey),
  );
}
