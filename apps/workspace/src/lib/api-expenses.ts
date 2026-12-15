import 'server-only';

import {
  ExpenseCategoryDtoSchema,
  ExpenseClaimDtoSchema,
  ExpenseClaimListItemDtoSchema,
  ExpenseClaimPreviewDtoSchema,
  ExpenseLimitDtoSchema,
  ExpenseHandoffDtoSchema,
  AdvanceOutstandingDtoSchema,
  TravelAdvanceDtoSchema,
  type CreateExpenseCategoryBody,
  type CreateExpenseClaimBody,
  type CreateExpenseLimitBody,
  type ExpenseCategoryDto,
  type ExpenseClaimDto,
  type ExpenseClaimListItemDto,
  type ExpenseClaimPreviewDto,
  type ExpenseLimitDto,
  type ExpenseHandoffDto,
  type AdvanceOutstandingDto,
  type AdvanceReasonBody,
  type AdvanceWriteOffBody,
  type CreateTravelAdvanceBody,
  type LinkClaimAdvanceBody,
  type ListTravelAdvancesQuery,
  type TravelAdvanceDto,
  type UpdateTravelAdvanceBody,
  type ListExpenseHandoffsQuery,
  type ListExpenseClaimsQuery,
  type PeopleVersionBodySchema,
  type PutExpenseClaimLinesBody,
  type UpdateExpenseCategoryBody,
  type UpdateExpenseClaimBody,
  type UpdateExpenseLimitBody,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import { seg } from './api-call';
import type { Session } from './session';

// The workspace's client of `/v1/expenses` (P7 H14): categories and limits for Finance, claims for everyone.
// Submit is the only write that takes an Idempotency-Key; it is an argument so a missing key is a compile error.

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

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

const categoryPath = (id: string) => `/v1/expenses/categories/${seg(id)}`;
const limitPath = (id: string) => `/v1/expenses/limits/${seg(id)}`;
const claimPath = (id: string) => `/v1/expenses/claims/${seg(id)}`;
const advancePath = (id: string) => `/v1/expenses/advances/${seg(id)}`;

// ------------------------------------------------------------------------------------------- setup

export function listExpenseCategories(session: Session): Promise<ExpenseCategoryDto[]> {
  return call(session, '/v1/expenses/categories', z.array(ExpenseCategoryDtoSchema));
}

export function createExpenseCategory(
  session: Session,
  body: CreateExpenseCategoryBody,
): Promise<ExpenseCategoryDto> {
  return call(session, '/v1/expenses/categories', ExpenseCategoryDtoSchema, json('POST', body));
}

export function updateExpenseCategory(
  session: Session,
  id: string,
  body: UpdateExpenseCategoryBody,
): Promise<ExpenseCategoryDto> {
  return call(session, categoryPath(id), ExpenseCategoryDtoSchema, json('PATCH', body));
}

export function listExpenseLimits(session: Session): Promise<ExpenseLimitDto[]> {
  return call(session, '/v1/expenses/limits', z.array(ExpenseLimitDtoSchema));
}

export function createExpenseLimit(
  session: Session,
  body: CreateExpenseLimitBody,
): Promise<ExpenseLimitDto> {
  return call(session, '/v1/expenses/limits', ExpenseLimitDtoSchema, json('POST', body));
}

export function updateExpenseLimit(
  session: Session,
  id: string,
  body: UpdateExpenseLimitBody,
): Promise<ExpenseLimitDto> {
  return call(session, limitPath(id), ExpenseLimitDtoSchema, json('PATCH', body));
}

// ------------------------------------------------------------------------------------------- claims

export function createExpenseClaim(
  session: Session,
  body: CreateExpenseClaimBody,
): Promise<ExpenseClaimDto> {
  return call(session, '/v1/expenses/claims', ExpenseClaimDtoSchema, json('POST', body));
}

export function updateExpenseClaim(
  session: Session,
  id: string,
  body: UpdateExpenseClaimBody,
): Promise<ExpenseClaimDto> {
  return call(session, claimPath(id), ExpenseClaimDtoSchema, json('PATCH', body));
}

export function putExpenseClaimLines(
  session: Session,
  id: string,
  body: PutExpenseClaimLinesBody,
): Promise<ExpenseClaimDto> {
  return call(session, `${claimPath(id)}/lines`, ExpenseClaimDtoSchema, json('PUT', body));
}

export function previewExpenseClaim(session: Session, id: string): Promise<ExpenseClaimPreviewDto> {
  return call(session, `${claimPath(id)}/preview`, ExpenseClaimPreviewDtoSchema, json('POST', {}));
}

export function submitExpenseClaim(
  session: Session,
  id: string,
  body: PeopleVersionBody,
  idempotencyKey: string,
): Promise<ExpenseClaimDto> {
  return call(
    session,
    `${claimPath(id)}/submit`,
    ExpenseClaimDtoSchema,
    write('POST', idempotencyKey, body),
  );
}

export function cancelExpenseClaim(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<ExpenseClaimDto> {
  return call(session, `${claimPath(id)}/cancel`, ExpenseClaimDtoSchema, json('POST', body));
}

export async function listExpenseClaims(
  session: Session,
  query: Partial<ListExpenseClaimsQuery> = {},
): Promise<{ items: ExpenseClaimListItemDto[]; total: number }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const v of value) params.append(key, String(v));
    else params.set(key, String(value));
  }
  const path = `/v1/expenses/claims${params.size ? `?${params}` : ''}`;
  const label = 'GET /v1/expenses/claims';
  const { res, body } = await send(session, path);
  const parsed = z.array(ExpenseClaimListItemDtoSchema).safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  const header = res.headers.get('x-total-count');
  if (header === null || !/^\d+$/.test(header))
    throw new ApiError(502, `${label} returned no total`);
  return { items: parsed.data, total: Number(header) };
}

export function getExpenseClaim(session: Session, id: string): Promise<ExpenseClaimDto> {
  return call(session, claimPath(id), ExpenseClaimDtoSchema);
}

export async function listExpenseHandoffs(
  session: Session,
  query: Partial<ListExpenseHandoffsQuery> = {},
): Promise<{ items: ExpenseHandoffDto[]; total: number }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) params.append(key, String(item));
    else params.set(key, String(value));
  }
  const path = `/v1/expenses/handoffs${params.size ? `?${params}` : ''}`;
  const label = 'GET /v1/expenses/handoffs';
  const { res, body } = await send(session, path);
  const parsed = z.array(ExpenseHandoffDtoSchema).safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  const header = res.headers.get('x-total-count');
  if (header === null || !/^\d+$/.test(header))
    throw new ApiError(502, `${label} returned no total`);
  return { items: parsed.data, total: Number(header) };
}

// ---------------------------------------------------------------------------------------- advances

export function createTravelAdvance(
  session: Session,
  body: CreateTravelAdvanceBody,
): Promise<TravelAdvanceDto> {
  return call(session, '/v1/expenses/advances', TravelAdvanceDtoSchema, json('POST', body));
}

export function updateTravelAdvance(
  session: Session,
  id: string,
  body: UpdateTravelAdvanceBody,
): Promise<TravelAdvanceDto> {
  return call(session, advancePath(id), TravelAdvanceDtoSchema, json('PATCH', body));
}

export function submitTravelAdvance(
  session: Session,
  id: string,
  body: PeopleVersionBody,
  idempotencyKey: string,
): Promise<TravelAdvanceDto> {
  return call(
    session,
    `${advancePath(id)}/submit`,
    TravelAdvanceDtoSchema,
    write('POST', idempotencyKey, body),
  );
}

export function cancelTravelAdvance(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<TravelAdvanceDto> {
  return call(session, `${advancePath(id)}/cancel`, TravelAdvanceDtoSchema, json('POST', body));
}

export function requestAdvanceRefund(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<TravelAdvanceDto> {
  return call(
    session,
    `${advancePath(id)}/refund-request`,
    TravelAdvanceDtoSchema,
    json('POST', body),
  );
}

export function sendAdvanceToRecovery(
  session: Session,
  id: string,
  body: AdvanceReasonBody,
): Promise<TravelAdvanceDto> {
  return call(
    session,
    `${advancePath(id)}/send-to-recovery`,
    TravelAdvanceDtoSchema,
    json('POST', body),
  );
}

export function writeOffAdvance(
  session: Session,
  id: string,
  body: AdvanceWriteOffBody,
  idempotencyKey: string,
): Promise<TravelAdvanceDto> {
  return call(
    session,
    `${advancePath(id)}/write-off`,
    TravelAdvanceDtoSchema,
    write('POST', idempotencyKey, body),
  );
}

export function linkClaimAdvance(
  session: Session,
  claimId: string,
  body: LinkClaimAdvanceBody,
): Promise<ExpenseClaimDto> {
  return call(
    session,
    `${claimPath(claimId)}/link-advance`,
    ExpenseClaimDtoSchema,
    json('POST', body),
  );
}

export async function listTravelAdvances(
  session: Session,
  query: Partial<ListTravelAdvancesQuery> = {},
): Promise<{ items: TravelAdvanceDto[]; total: number }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) params.append(key, String(item));
    else params.set(key, String(value));
  }
  const path = `/v1/expenses/advances${params.size ? `?${params}` : ''}`;
  const label = 'GET /v1/expenses/advances';
  const { res, body } = await send(session, path);
  const parsed = z.array(TravelAdvanceDtoSchema).safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  const header = res.headers.get('x-total-count');
  if (header === null || !/^\d+$/.test(header))
    throw new ApiError(502, `${label} returned no total`);
  return { items: parsed.data, total: Number(header) };
}

export function getAdvanceOutstanding(
  session: Session,
  asOf?: string,
): Promise<AdvanceOutstandingDto> {
  const params = new URLSearchParams();
  if (asOf !== undefined) params.set('asOf', asOf);
  return call(
    session,
    `/v1/expenses/advances/outstanding${params.size ? `?${params}` : ''}`,
    AdvanceOutstandingDtoSchema,
  );
}

export function getTravelAdvance(session: Session, id: string): Promise<TravelAdvanceDto> {
  return call(session, advancePath(id), TravelAdvanceDtoSchema);
}
