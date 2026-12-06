import 'server-only';

import {
  type CreateEmployeeBankAccountBody,
  type CreateEmployeeBody,
  type EmployeeBankAccountDto,
  type EmployeeDto,
  type EmployeeIdentifierDto,
  type EmployeeIdentifierKind,
  type EmployeeListItemDto,
  type EmployeeStatus,
  type EmployeeStatusMoveBody,
  type LinkEmployeeUserBody,
  type ListEmployeesQuery,
  type MyEmployeeDto,
  type RecordEmployeeExitBody,
  type RehireEmployeeBody,
  type RevealedValueDto,
  type SetEmployeeIdentifierBody,
  type UpdateEmployeeBody,
  type UpdateEmployeePersonalBody,
} from '@bos/contracts';

import type { Session } from './session';

// The workspace's client of `/v1/employees` and `/v1/me/employee` (P7, H02). Creates take the Idempotency-Key the
// API requires; identity number and bank account writes and reveals take the fresh ID token for `x-bos-id-token`.

export type EmployeesQuery = Partial<Omit<ListEmployeesQuery, 'status' | 'limit' | 'offset'>> & {
  status?: readonly EmployeeStatus[] | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
};
export type EmployeesPage = { items: EmployeeListItemDto[]; total: number };

export function getMyEmployee(session: Session): Promise<MyEmployeeDto> {
  throw new Error('not implemented');
}

export function listEmployees(session: Session, query?: EmployeesQuery): Promise<EmployeesPage> {
  throw new Error('not implemented');
}

export function getEmployee(session: Session, id: string): Promise<EmployeeDto> {
  throw new Error('not implemented');
}

export function createEmployee(
  session: Session,
  body: CreateEmployeeBody,
  idempotencyKey: string,
): Promise<EmployeeDto> {
  throw new Error('not implemented');
}

export function updateEmployee(
  session: Session,
  id: string,
  body: UpdateEmployeeBody,
): Promise<EmployeeDto> {
  throw new Error('not implemented');
}

export function updateEmployeePersonal(
  session: Session,
  id: string,
  body: UpdateEmployeePersonalBody,
): Promise<EmployeeDto> {
  throw new Error('not implemented');
}

export function moveEmployeeStatus(
  session: Session,
  id: string,
  move: 'activate' | 'suspend' | 'resume',
  body: EmployeeStatusMoveBody,
): Promise<EmployeeDto> {
  throw new Error('not implemented');
}

export function recordEmployeeExit(
  session: Session,
  id: string,
  body: RecordEmployeeExitBody,
): Promise<EmployeeDto> {
  throw new Error('not implemented');
}

export function rehireEmployee(
  session: Session,
  id: string,
  body: RehireEmployeeBody,
  idempotencyKey: string,
): Promise<EmployeeDto> {
  throw new Error('not implemented');
}

export function linkEmployeeUser(
  session: Session,
  id: string,
  body: LinkEmployeeUserBody,
): Promise<EmployeeDto> {
  throw new Error('not implemented');
}

export function unlinkEmployeeUser(
  session: Session,
  id: string,
  expectedVersion: number,
): Promise<EmployeeDto> {
  throw new Error('not implemented');
}

export function setEmployeeIdentifier(
  session: Session,
  id: string,
  kind: EmployeeIdentifierKind,
  body: SetEmployeeIdentifierBody,
  idToken: string,
): Promise<EmployeeIdentifierDto> {
  throw new Error('not implemented');
}

export function revealEmployeeIdentifier(
  session: Session,
  id: string,
  kind: EmployeeIdentifierKind,
  idToken: string,
): Promise<RevealedValueDto> {
  throw new Error('not implemented');
}

export function listEmployeeBankAccounts(
  session: Session,
  id: string,
): Promise<EmployeeBankAccountDto[]> {
  throw new Error('not implemented');
}

export function createEmployeeBankAccount(
  session: Session,
  id: string,
  body: CreateEmployeeBankAccountBody,
  idempotencyKey: string,
  idToken: string,
): Promise<EmployeeBankAccountDto> {
  throw new Error('not implemented');
}

export function retireEmployeeBankAccount(
  session: Session,
  id: string,
  accountId: string,
  expectedVersion: number,
  idToken: string,
): Promise<EmployeeBankAccountDto> {
  throw new Error('not implemented');
}

export function setPrimaryEmployeeBankAccount(
  session: Session,
  id: string,
  accountId: string,
  expectedVersion: number,
  idToken: string,
): Promise<EmployeeBankAccountDto> {
  throw new Error('not implemented');
}

export function revealEmployeeBankAccount(
  session: Session,
  id: string,
  accountId: string,
  idToken: string,
): Promise<RevealedValueDto> {
  throw new Error('not implemented');
}
