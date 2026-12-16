import 'server-only';

import {
  PayrollComponentDtoSchema,
  PayrollTableDtoSchema,
  TestCalculationDtoSchema,
  type CreateComponentVersionBody,
  type CreatePayrollComponentBody,
  type PayrollComponentDto,
  type PayrollTableDto,
  type PayrollTableListQuery,
  type SavePayrollTableBody,
  type TestCalculationBody,
  type TestCalculationDto,
  type UpdatePayrollComponentBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, listQuery, seg } from '@/lib/api-procurement';

import type { Session } from './session';

const components = '/v1/payroll/components';
const tables = '/v1/payroll/tables';

export function listPayrollComponents(session: Session): Promise<PayrollComponentDto[]> {
  return call(session, components, z.array(PayrollComponentDtoSchema));
}

export function createPayrollComponent(
  session: Session,
  body: CreatePayrollComponentBody,
  key: string,
): Promise<PayrollComponentDto> {
  return call(session, components, PayrollComponentDtoSchema, jsonInit('POST', body, key));
}

export function updatePayrollComponent(
  session: Session,
  id: string,
  body: UpdatePayrollComponentBody,
  key: string,
): Promise<PayrollComponentDto> {
  return call(
    session,
    `${components}/${seg(id)}`,
    PayrollComponentDtoSchema,
    jsonInit('PATCH', body, key),
  );
}

export function addPayrollComponentVersion(
  session: Session,
  id: string,
  body: CreateComponentVersionBody,
  key: string,
): Promise<PayrollComponentDto> {
  return call(
    session,
    `${components}/${seg(id)}/versions`,
    PayrollComponentDtoSchema,
    jsonInit('POST', body, key),
  );
}

export function runTestCalculation(
  session: Session,
  body: TestCalculationBody,
): Promise<TestCalculationDto> {
  return call(session, '/v1/payroll/test-calculation', TestCalculationDtoSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function listPayrollTables(
  session: Session,
  query?: PayrollTableListQuery,
): Promise<PayrollTableDto[]> {
  return call(session, listQuery(tables, { key: query?.key }), z.array(PayrollTableDtoSchema));
}

export function savePayrollTable(
  session: Session,
  body: SavePayrollTableBody,
  key: string,
): Promise<PayrollTableDto> {
  return call(session, tables, PayrollTableDtoSchema, jsonInit('PUT', body, key));
}
