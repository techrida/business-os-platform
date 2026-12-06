import 'server-only';

import {
  EmployeeBankAccountDtoSchema,
  EmployeeDtoSchema,
  EmployeeIdentifierDtoSchema,
  EmployeeListItemDtoSchema,
  MyEmployeeDtoSchema,
  RevealedValueDtoSchema,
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
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

// The workspace's client of `/v1/employees` and `/v1/me/employee` (P7, H02). Creates take the Idempotency-Key the
// API requires; identity number and bank account writes and reveals take the fresh ID token for `x-bos-id-token`.

async function send(
  session: Session,
  path: string,
  init?: RequestInit,
): Promise<{ res: Response; body: unknown }> {
  const res = await apiFetch(session, path, init);
  const text = await res.text();
  let body: unknown = text || undefined;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    /* Keep a non-JSON error body as text. */
  }
  if (!res.ok) {
    const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
    throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  }
  return { res, body };
}

async function call<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const { body } = await send(session, path, init);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  }
  return parsed.data;
}

const seg = encodeURIComponent;

function write(method: string, idempotencyKey: string, body?: unknown): RequestInit {
  return {
    method,
    headers: {
      'idempotency-key': idempotencyKey,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

function totalOf(res: Response, label: string, issues?: unknown): number {
  const header = res.headers.get('x-total-count');
  if (header === null || !/^\d+$/.test(header))
    throw new ApiError(502, `${label} returned no total`, issues);
  return Number(header);
}

function json(method: string, body: unknown, idToken?: string): RequestInit {
  return {
    method,
    headers: {
      'content-type': 'application/json',
      ...(idToken === undefined ? {} : { 'x-bos-id-token': idToken }),
    },
    body: JSON.stringify(body),
  };
}

const employeePath = (id: string) => `/v1/employees/${seg(id)}`;

export type EmployeesQuery = Partial<Omit<ListEmployeesQuery, 'status' | 'limit' | 'offset'>> & {
  status?: readonly EmployeeStatus[] | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
};
export type EmployeesPage = { items: EmployeeListItemDto[]; total: number };

export function getMyEmployee(session: Session): Promise<MyEmployeeDto> {
  return call(session, '/v1/me/employee', MyEmployeeDtoSchema);
}

export async function listEmployees(
  session: Session,
  query: EmployeesQuery = {},
): Promise<EmployeesPage> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const v of value) params.append(key, String(v));
    else params.set(key, String(value));
  }
  const path = `/v1/employees${params.size ? `?${params}` : ''}`;
  const { res, body } = await send(session, path);
  const parsed = z.array(EmployeeListItemDtoSchema).safeParse(body);
  const label = 'GET /v1/employees';
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  return { items: parsed.data, total: totalOf(res, label) };
}

export function getEmployee(session: Session, id: string): Promise<EmployeeDto> {
  return call(session, employeePath(id), EmployeeDtoSchema);
}

export function createEmployee(
  session: Session,
  body: CreateEmployeeBody,
  idempotencyKey: string,
): Promise<EmployeeDto> {
  return call(session, '/v1/employees', EmployeeDtoSchema, write('POST', idempotencyKey, body));
}

export function updateEmployee(
  session: Session,
  id: string,
  body: UpdateEmployeeBody,
): Promise<EmployeeDto> {
  return call(session, employeePath(id), EmployeeDtoSchema, json('PATCH', body));
}

export function updateEmployeePersonal(
  session: Session,
  id: string,
  body: UpdateEmployeePersonalBody,
): Promise<EmployeeDto> {
  return call(session, `${employeePath(id)}/personal`, EmployeeDtoSchema, json('PATCH', body));
}

export function moveEmployeeStatus(
  session: Session,
  id: string,
  move: 'activate' | 'suspend' | 'resume',
  body: EmployeeStatusMoveBody,
): Promise<EmployeeDto> {
  return call(session, `${employeePath(id)}/${move}`, EmployeeDtoSchema, json('POST', body));
}

export function recordEmployeeExit(
  session: Session,
  id: string,
  body: RecordEmployeeExitBody,
): Promise<EmployeeDto> {
  return call(session, `${employeePath(id)}/exit`, EmployeeDtoSchema, json('POST', body));
}

export function rehireEmployee(
  session: Session,
  id: string,
  body: RehireEmployeeBody,
  idempotencyKey: string,
): Promise<EmployeeDto> {
  return call(
    session,
    `${employeePath(id)}/rehire`,
    EmployeeDtoSchema,
    write('POST', idempotencyKey, body),
  );
}

export function linkEmployeeUser(
  session: Session,
  id: string,
  body: LinkEmployeeUserBody,
): Promise<EmployeeDto> {
  return call(session, `${employeePath(id)}/link-user`, EmployeeDtoSchema, json('POST', body));
}

export function unlinkEmployeeUser(
  session: Session,
  id: string,
  expectedVersion: number,
): Promise<EmployeeDto> {
  return call(
    session,
    `${employeePath(id)}/link-user?expectedVersion=${expectedVersion}`,
    EmployeeDtoSchema,
    { method: 'DELETE' },
  );
}

export function setEmployeeIdentifier(
  session: Session,
  id: string,
  kind: EmployeeIdentifierKind,
  body: SetEmployeeIdentifierBody,
  idToken: string,
): Promise<EmployeeIdentifierDto> {
  return call(
    session,
    `${employeePath(id)}/identifiers/${seg(kind)}`,
    EmployeeIdentifierDtoSchema,
    json('PUT', body, idToken),
  );
}

export function revealEmployeeIdentifier(
  session: Session,
  id: string,
  kind: EmployeeIdentifierKind,
  idToken: string,
): Promise<RevealedValueDto> {
  return call(
    session,
    `${employeePath(id)}/identifiers/${seg(kind)}/reveal`,
    RevealedValueDtoSchema,
    { method: 'POST', headers: { 'x-bos-id-token': idToken } },
  );
}

export function listEmployeeBankAccounts(
  session: Session,
  id: string,
): Promise<EmployeeBankAccountDto[]> {
  return call(session, `${employeePath(id)}/bank-accounts`, z.array(EmployeeBankAccountDtoSchema));
}

export function createEmployeeBankAccount(
  session: Session,
  id: string,
  body: CreateEmployeeBankAccountBody,
  idempotencyKey: string,
  idToken: string,
): Promise<EmployeeBankAccountDto> {
  return call(session, `${employeePath(id)}/bank-accounts`, EmployeeBankAccountDtoSchema, {
    method: 'POST',
    headers: {
      'idempotency-key': idempotencyKey,
      'content-type': 'application/json',
      'x-bos-id-token': idToken,
    },
    body: JSON.stringify(body),
  });
}

export function retireEmployeeBankAccount(
  session: Session,
  id: string,
  accountId: string,
  expectedVersion: number,
  idToken: string,
): Promise<EmployeeBankAccountDto> {
  return call(
    session,
    `${employeePath(id)}/bank-accounts/${seg(accountId)}/retire`,
    EmployeeBankAccountDtoSchema,
    json('POST', { expectedVersion }, idToken),
  );
}

export function setPrimaryEmployeeBankAccount(
  session: Session,
  id: string,
  accountId: string,
  expectedVersion: number,
  idToken: string,
): Promise<EmployeeBankAccountDto> {
  return call(
    session,
    `${employeePath(id)}/bank-accounts/${seg(accountId)}/set-primary`,
    EmployeeBankAccountDtoSchema,
    json('POST', { expectedVersion }, idToken),
  );
}

export function revealEmployeeBankAccount(
  session: Session,
  id: string,
  accountId: string,
  idToken: string,
): Promise<RevealedValueDto> {
  return call(
    session,
    `${employeePath(id)}/bank-accounts/${seg(accountId)}/reveal`,
    RevealedValueDtoSchema,
    { method: 'POST', headers: { 'x-bos-id-token': idToken } },
  );
}
