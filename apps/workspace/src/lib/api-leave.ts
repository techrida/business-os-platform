import 'server-only';

import {
  LeaveAccrualRunDtoSchema,
  LeaveBalanceDtoSchema,
  LeaveBalanceEntryDtoSchema,
  LeaveTypeDtoSchema,
  LeaveYearDtoSchema,
  LeaveRequestDtoSchema,
  LeaveRequestPreviewDtoSchema,
  LeaveOverviewDtoSchema,
  LeaveTeamCalendarDtoSchema,
  type LeaveRequestDto,
  type LeaveRequestPreviewDto,
  type LeaveRequestInput,
  type CreateLeaveRequestBody,
  type UpdateLeaveRequestBody,
  type LeaveCancelRequestBody,
  type DecideLeaveCancelBody,
  type ListLeaveRequestsQuery,
  type CreateLeaveAdjustmentBody,
  type CreateLeavePolicyBody,
  type CreateLeaveTypeBody,
  type CreateLeaveYearBody,
  type LeaveAccrualRunDto,
  type LeaveBalanceDto,
  type LeaveBalanceEntryDto,
  type LeaveTypeDto,
  type LeaveYearDto,
  type ListLeaveBalanceEntriesQuery,
  type ListLeaveBalancesQuery,
  type PeopleVersionBodySchema,
  type RunLeaveAccrualBody,
  type UpdateLeaveTypeBody,
  type LeaveTeamCalendarDto,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

// The workspace's client of `/v1/leave` (P7 unit H11): leave types and their dated rules, leave years,
// balances and their ledger, adjustments and accrual runs. The adjustment takes the Idempotency-Key the
// API requires as an argument, so a missing key is a compile error rather than a 400.

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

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

/** A JSON body with no Idempotency-Key (every leave write except the adjustment). */
function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

/** `?a=1&b=2` of the defined values, or '' when none is. */
function query(values: Readonly<Record<string, string | number | undefined>>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

function totalOf(res: Response, label: string): number {
  const header = res.headers.get('x-total-count');
  if (header === null || !/^\d+$/.test(header))
    throw new ApiError(502, `${label} returned no total`);
  return Number(header);
}

const typePath = (id: string): string => `/v1/leave/types/${seg(id)}`;

// ------------------------------------------------------------------------------------------- types

export function listLeaveTypes(session: Session): Promise<LeaveTypeDto[]> {
  return call(session, '/v1/leave/types', z.array(LeaveTypeDtoSchema));
}

export function getLeaveType(session: Session, id: string): Promise<LeaveTypeDto> {
  return call(session, typePath(id), LeaveTypeDtoSchema);
}

export function createLeaveType(
  session: Session,
  body: CreateLeaveTypeBody,
): Promise<LeaveTypeDto> {
  return call(session, '/v1/leave/types', LeaveTypeDtoSchema, json('POST', body));
}

export function updateLeaveType(
  session: Session,
  id: string,
  body: UpdateLeaveTypeBody,
): Promise<LeaveTypeDto> {
  return call(session, typePath(id), LeaveTypeDtoSchema, json('PATCH', body));
}

export function addLeavePolicy(
  session: Session,
  id: string,
  body: CreateLeavePolicyBody,
): Promise<LeaveTypeDto> {
  return call(session, `${typePath(id)}/policies`, LeaveTypeDtoSchema, json('POST', body));
}

export function confirmLeavePolicy(
  session: Session,
  id: string,
  policyId: string,
  body: PeopleVersionBody,
): Promise<LeaveTypeDto> {
  return call(
    session,
    `${typePath(id)}/policies/${seg(policyId)}/confirm`,
    LeaveTypeDtoSchema,
    json('POST', body),
  );
}

export function activateLeaveType(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<LeaveTypeDto> {
  return call(session, `${typePath(id)}/activate`, LeaveTypeDtoSchema, json('POST', body));
}

export function retireLeaveType(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<LeaveTypeDto> {
  return call(session, `${typePath(id)}/retire`, LeaveTypeDtoSchema, json('POST', body));
}

// ------------------------------------------------------------------------------------------- years

export function listLeaveYears(session: Session): Promise<LeaveYearDto[]> {
  return call(session, '/v1/leave/years', z.array(LeaveYearDtoSchema));
}

export function createLeaveYear(
  session: Session,
  body: CreateLeaveYearBody,
): Promise<LeaveYearDto> {
  return call(session, '/v1/leave/years', LeaveYearDtoSchema, json('POST', body));
}

export function closeLeaveYear(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<LeaveYearDto> {
  return call(session, `/v1/leave/years/${seg(id)}/close`, LeaveYearDtoSchema, json('POST', body));
}

// ---------------------------------------------------------------------------------------- balances

export async function listLeaveBalances(
  session: Session,
  q: Partial<ListLeaveBalancesQuery> = {},
): Promise<{ items: LeaveBalanceDto[]; total: number }> {
  const path = `/v1/leave/balances${query(q)}`;
  const label = 'GET /v1/leave/balances';
  const { res, body } = await send(session, path);
  const parsed = z.array(LeaveBalanceDtoSchema).safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  return { items: parsed.data, total: totalOf(res, label) };
}

export function listLeaveBalanceEntries(
  session: Session,
  employeeId: string,
  q: ListLeaveBalanceEntriesQuery = {},
): Promise<LeaveBalanceEntryDto[]> {
  return call(
    session,
    `/v1/leave/balances/${seg(employeeId)}/entries${query(q)}`,
    z.array(LeaveBalanceEntryDtoSchema),
  );
}

export function createLeaveAdjustment(
  session: Session,
  body: CreateLeaveAdjustmentBody,
  idempotencyKey: string,
): Promise<LeaveBalanceEntryDto> {
  return call(
    session,
    '/v1/leave/adjustments',
    LeaveBalanceEntryDtoSchema,
    write('POST', idempotencyKey, body),
  );
}

// ------------------------------------------------------------------------------------ accrual runs

export function listLeaveAccrualRuns(session: Session): Promise<LeaveAccrualRunDto[]> {
  return call(session, '/v1/leave/accrual-runs', z.array(LeaveAccrualRunDtoSchema));
}

export function runLeaveAccrual(
  session: Session,
  body: RunLeaveAccrualBody,
): Promise<LeaveAccrualRunDto> {
  return call(session, '/v1/leave/accrual-runs', LeaveAccrualRunDtoSchema, json('POST', body));
}

// ------------------------------------------------------------------------------------ leave requests

export function previewLeaveRequest(
  session: Session,
  body: LeaveRequestInput,
): Promise<LeaveRequestPreviewDto> {
  return call(
    session,
    '/v1/leave/requests/preview',
    LeaveRequestPreviewDtoSchema,
    json('POST', body),
  );
}

export function createLeaveRequest(
  session: Session,
  body: CreateLeaveRequestBody,
): Promise<LeaveRequestDto> {
  return call(session, '/v1/leave/requests', LeaveRequestDtoSchema, json('POST', body));
}

export function updateLeaveRequest(
  session: Session,
  id: string,
  body: UpdateLeaveRequestBody,
): Promise<LeaveRequestDto> {
  return call(session, `/v1/leave/requests/${seg(id)}`, LeaveRequestDtoSchema, json('PATCH', body));
}

export function submitLeaveRequest(
  session: Session,
  id: string,
  body: PeopleVersionBody,
  idempotencyKey: string,
): Promise<LeaveRequestDto> {
  return call(
    session,
    `/v1/leave/requests/${seg(id)}/submit`,
    LeaveRequestDtoSchema,
    write('POST', idempotencyKey, body),
  );
}

export function cancelLeaveRequest(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<LeaveRequestDto> {
  return call(
    session,
    `/v1/leave/requests/${seg(id)}/cancel`,
    LeaveRequestDtoSchema,
    json('POST', body),
  );
}

export function askToCancelLeaveRequest(
  session: Session,
  id: string,
  body: LeaveCancelRequestBody,
): Promise<LeaveRequestDto> {
  return call(
    session,
    `/v1/leave/requests/${seg(id)}/cancel-request`,
    LeaveRequestDtoSchema,
    json('POST', body),
  );
}

export function decideLeaveCancel(
  session: Session,
  id: string,
  body: DecideLeaveCancelBody,
): Promise<LeaveRequestDto> {
  return call(
    session,
    `/v1/leave/requests/${seg(id)}/cancel-request/decide`,
    LeaveRequestDtoSchema,
    json('POST', body),
  );
}

export function markLeaveEvidenceSeen(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<LeaveRequestDto> {
  return call(
    session,
    `/v1/leave/requests/${seg(id)}/evidence-seen`,
    LeaveRequestDtoSchema,
    json('POST', body),
  );
}

export async function listLeaveRequests(
  session: Session,
  q: Partial<ListLeaveRequestsQuery> = {},
): Promise<{ items: LeaveRequestDto[]; total: number }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(q)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) params.append(key, String(item));
    else params.set(key, String(value));
  }
  const path = `/v1/leave/requests${params.size ? `?${params.toString()}` : ''}`;
  const label = 'GET /v1/leave/requests';
  const { res, body } = await send(session, path);
  const parsed = z.array(LeaveRequestDtoSchema).safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  return { items: parsed.data, total: totalOf(res, label) };
}

export function getLeaveRequest(session: Session, id: string): Promise<LeaveRequestDto> {
  return call(session, `/v1/leave/requests/${seg(id)}`, LeaveRequestDtoSchema);
}

export function getLeaveOverview(
  session: Session,
): Promise<import('@bos/contracts').LeaveOverviewDto> {
  return call(session, '/v1/leave/overview', LeaveOverviewDtoSchema);
}

export function getLeaveTeamCalendar(
  session: Session,
  month: string,
): Promise<LeaveTeamCalendarDto> {
  const params = new URLSearchParams({ month });
  return call(
    session,
    `/v1/leave/team-calendar?${params.toString()}`,
    LeaveTeamCalendarDtoSchema,
  );
}
