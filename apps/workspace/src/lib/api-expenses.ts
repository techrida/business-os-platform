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

import { call, callStrictList, jsonInit, queryPath, seg } from './api-call';
import type { Session } from './session';

// The workspace's client of `/v1/expenses` (P7 H14): categories and limits for Finance, claims for everyone.
// Submit is the only write that takes an Idempotency-Key; it is an argument so a missing key is a compile error.

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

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
  return call(session, '/v1/expenses/categories', ExpenseCategoryDtoSchema, jsonInit('POST', body));
}

export function updateExpenseCategory(
  session: Session,
  id: string,
  body: UpdateExpenseCategoryBody,
): Promise<ExpenseCategoryDto> {
  return call(session, categoryPath(id), ExpenseCategoryDtoSchema, jsonInit('PATCH', body));
}

export function listExpenseLimits(session: Session): Promise<ExpenseLimitDto[]> {
  return call(session, '/v1/expenses/limits', z.array(ExpenseLimitDtoSchema));
}

export function createExpenseLimit(
  session: Session,
  body: CreateExpenseLimitBody,
): Promise<ExpenseLimitDto> {
  return call(session, '/v1/expenses/limits', ExpenseLimitDtoSchema, jsonInit('POST', body));
}

export function updateExpenseLimit(
  session: Session,
  id: string,
  body: UpdateExpenseLimitBody,
): Promise<ExpenseLimitDto> {
  return call(session, limitPath(id), ExpenseLimitDtoSchema, jsonInit('PATCH', body));
}

// ------------------------------------------------------------------------------------------- claims

export function createExpenseClaim(
  session: Session,
  body: CreateExpenseClaimBody,
): Promise<ExpenseClaimDto> {
  return call(session, '/v1/expenses/claims', ExpenseClaimDtoSchema, jsonInit('POST', body));
}

export function updateExpenseClaim(
  session: Session,
  id: string,
  body: UpdateExpenseClaimBody,
): Promise<ExpenseClaimDto> {
  return call(session, claimPath(id), ExpenseClaimDtoSchema, jsonInit('PATCH', body));
}

export function putExpenseClaimLines(
  session: Session,
  id: string,
  body: PutExpenseClaimLinesBody,
): Promise<ExpenseClaimDto> {
  return call(session, `${claimPath(id)}/lines`, ExpenseClaimDtoSchema, jsonInit('PUT', body));
}

export function previewExpenseClaim(session: Session, id: string): Promise<ExpenseClaimPreviewDto> {
  return call(
    session,
    `${claimPath(id)}/preview`,
    ExpenseClaimPreviewDtoSchema,
    jsonInit('POST', {}),
  );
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
    jsonInit('POST', body, idempotencyKey),
  );
}

export function cancelExpenseClaim(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<ExpenseClaimDto> {
  return call(session, `${claimPath(id)}/cancel`, ExpenseClaimDtoSchema, jsonInit('POST', body));
}

export function listExpenseClaims(
  session: Session,
  query: Partial<ListExpenseClaimsQuery> = {},
): Promise<{ items: ExpenseClaimListItemDto[]; total: number }> {
  return callStrictList(
    session,
    queryPath('/v1/expenses/claims', query),
    ExpenseClaimListItemDtoSchema,
  );
}

export function getExpenseClaim(session: Session, id: string): Promise<ExpenseClaimDto> {
  return call(session, claimPath(id), ExpenseClaimDtoSchema);
}

export function listExpenseHandoffs(
  session: Session,
  query: Partial<ListExpenseHandoffsQuery> = {},
): Promise<{ items: ExpenseHandoffDto[]; total: number }> {
  return callStrictList(
    session,
    queryPath('/v1/expenses/handoffs', query),
    ExpenseHandoffDtoSchema,
  );
}

// ---------------------------------------------------------------------------------------- advances

export function createTravelAdvance(
  session: Session,
  body: CreateTravelAdvanceBody,
): Promise<TravelAdvanceDto> {
  return call(session, '/v1/expenses/advances', TravelAdvanceDtoSchema, jsonInit('POST', body));
}

export function updateTravelAdvance(
  session: Session,
  id: string,
  body: UpdateTravelAdvanceBody,
): Promise<TravelAdvanceDto> {
  return call(session, advancePath(id), TravelAdvanceDtoSchema, jsonInit('PATCH', body));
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
    jsonInit('POST', body, idempotencyKey),
  );
}

export function cancelTravelAdvance(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<TravelAdvanceDto> {
  return call(session, `${advancePath(id)}/cancel`, TravelAdvanceDtoSchema, jsonInit('POST', body));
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
    jsonInit('POST', body),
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
    jsonInit('POST', body),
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
    jsonInit('POST', body, idempotencyKey),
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
    jsonInit('POST', body),
  );
}

export function listTravelAdvances(
  session: Session,
  query: Partial<ListTravelAdvancesQuery> = {},
): Promise<{ items: TravelAdvanceDto[]; total: number }> {
  return callStrictList(session, queryPath('/v1/expenses/advances', query), TravelAdvanceDtoSchema);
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
