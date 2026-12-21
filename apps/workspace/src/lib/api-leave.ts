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

import { call, callStrictList, jsonInit, queryPath, seg } from './api-call';
import type { Session } from './session';

// The workspace's client of `/v1/leave` (P7 unit H11): leave types and their dated rules, leave years,
// balances and their ledger, adjustments and accrual runs. The adjustment takes the Idempotency-Key the
// API requires as an argument, so a missing key is a compile error rather than a 400.

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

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
  return call(session, '/v1/leave/types', LeaveTypeDtoSchema, jsonInit('POST', body));
}

export function updateLeaveType(
  session: Session,
  id: string,
  body: UpdateLeaveTypeBody,
): Promise<LeaveTypeDto> {
  return call(session, typePath(id), LeaveTypeDtoSchema, jsonInit('PATCH', body));
}

export function addLeavePolicy(
  session: Session,
  id: string,
  body: CreateLeavePolicyBody,
): Promise<LeaveTypeDto> {
  return call(session, `${typePath(id)}/policies`, LeaveTypeDtoSchema, jsonInit('POST', body));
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
    jsonInit('POST', body),
  );
}

export function activateLeaveType(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<LeaveTypeDto> {
  return call(session, `${typePath(id)}/activate`, LeaveTypeDtoSchema, jsonInit('POST', body));
}

export function retireLeaveType(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<LeaveTypeDto> {
  return call(session, `${typePath(id)}/retire`, LeaveTypeDtoSchema, jsonInit('POST', body));
}

// ------------------------------------------------------------------------------------------- years

export function listLeaveYears(session: Session): Promise<LeaveYearDto[]> {
  return call(session, '/v1/leave/years', z.array(LeaveYearDtoSchema));
}

export function createLeaveYear(
  session: Session,
  body: CreateLeaveYearBody,
): Promise<LeaveYearDto> {
  return call(session, '/v1/leave/years', LeaveYearDtoSchema, jsonInit('POST', body));
}

export function closeLeaveYear(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<LeaveYearDto> {
  return call(
    session,
    `/v1/leave/years/${seg(id)}/close`,
    LeaveYearDtoSchema,
    jsonInit('POST', body),
  );
}

// ---------------------------------------------------------------------------------------- balances

export function listLeaveBalances(
  session: Session,
  q: Partial<ListLeaveBalancesQuery> = {},
): Promise<{ items: LeaveBalanceDto[]; total: number }> {
  return callStrictList(session, queryPath('/v1/leave/balances', q), LeaveBalanceDtoSchema);
}

export function listLeaveBalanceEntries(
  session: Session,
  employeeId: string,
  q: ListLeaveBalanceEntriesQuery = {},
): Promise<LeaveBalanceEntryDto[]> {
  return call(
    session,
    queryPath(`/v1/leave/balances/${seg(employeeId)}/entries`, q),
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
    jsonInit('POST', body, idempotencyKey),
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
  return call(session, '/v1/leave/accrual-runs', LeaveAccrualRunDtoSchema, jsonInit('POST', body));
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
    jsonInit('POST', body),
  );
}

export function createLeaveRequest(
  session: Session,
  body: CreateLeaveRequestBody,
): Promise<LeaveRequestDto> {
  return call(session, '/v1/leave/requests', LeaveRequestDtoSchema, jsonInit('POST', body));
}

export function updateLeaveRequest(
  session: Session,
  id: string,
  body: UpdateLeaveRequestBody,
): Promise<LeaveRequestDto> {
  return call(
    session,
    `/v1/leave/requests/${seg(id)}`,
    LeaveRequestDtoSchema,
    jsonInit('PATCH', body),
  );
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
    jsonInit('POST', body, idempotencyKey),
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
    jsonInit('POST', body),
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
    jsonInit('POST', body),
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
    jsonInit('POST', body),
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
    jsonInit('POST', body),
  );
}

export function listLeaveRequests(
  session: Session,
  q: Partial<ListLeaveRequestsQuery> = {},
): Promise<{ items: LeaveRequestDto[]; total: number }> {
  return callStrictList(session, queryPath('/v1/leave/requests', q), LeaveRequestDtoSchema);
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
  return call(session, `/v1/leave/team-calendar?${params.toString()}`, LeaveTeamCalendarDtoSchema);
}
