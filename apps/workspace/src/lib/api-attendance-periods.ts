import 'server-only';

import {
  AttendanceCorrectionDtoSchema,
  AttendancePeriodDtoSchema,
  type AttendanceCorrectionDto,
  type AttendancePeriodDto,
  type CreateAttendanceCorrectionBody,
  type ListAttendanceCorrectionsQuery,
  type PeopleVersionBodySchema,
  type PeriodReopenRequestBody,
  type UpdateAttendanceCorrectionBody,
} from '@bos/contracts';
import type { z } from 'zod';

import { call, callStrictList, jsonInit, queryPath, seg } from './api-call';
import type { Session } from './session';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

export function createAttendanceCorrection(
  session: Session,
  body: CreateAttendanceCorrectionBody,
): Promise<AttendanceCorrectionDto> {
  return call(
    session,
    '/v1/attendance/corrections',
    AttendanceCorrectionDtoSchema,
    jsonInit('POST', body),
  );
}

export function updateAttendanceCorrection(
  session: Session,
  id: string,
  body: UpdateAttendanceCorrectionBody,
): Promise<AttendanceCorrectionDto> {
  return call(
    session,
    `/v1/attendance/corrections/${seg(id)}`,
    AttendanceCorrectionDtoSchema,
    jsonInit('PATCH', body),
  );
}

export function submitAttendanceCorrection(
  session: Session,
  id: string,
  body: PeopleVersionBody,
  idempotencyKey: string,
): Promise<AttendanceCorrectionDto> {
  return call(
    session,
    `/v1/attendance/corrections/${seg(id)}/submit`,
    AttendanceCorrectionDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function cancelAttendanceCorrection(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<AttendanceCorrectionDto> {
  return call(
    session,
    `/v1/attendance/corrections/${seg(id)}/cancel`,
    AttendanceCorrectionDtoSchema,
    jsonInit('POST', body),
  );
}

export function listAttendanceCorrections(
  session: Session,
  query: Partial<ListAttendanceCorrectionsQuery> = {},
): Promise<{ items: AttendanceCorrectionDto[]; total: number }> {
  return callStrictList(
    session,
    queryPath('/v1/attendance/corrections', query),
    AttendanceCorrectionDtoSchema,
  );
}

export function getAttendanceCorrection(
  session: Session,
  id: string,
): Promise<AttendanceCorrectionDto> {
  return call(session, `/v1/attendance/corrections/${seg(id)}`, AttendanceCorrectionDtoSchema);
}

export function listAttendancePeriods(
  session: Session,
  query: { bsYear?: number } = {},
): Promise<AttendancePeriodDto[]> {
  const qs = query.bsYear === undefined ? '' : `?bsYear=${query.bsYear}`;
  return call(session, `/v1/attendance/periods${qs}`, AttendancePeriodDtoSchema.array());
}

export function ensureAttendancePeriods(
  session: Session,
  query: { bsYear?: number } = {},
): Promise<AttendancePeriodDto[]> {
  const body = query.bsYear === undefined ? {} : { bsYear: query.bsYear };
  return call(
    session,
    '/v1/attendance/periods/ensure',
    AttendancePeriodDtoSchema.array(),
    jsonInit('POST', body),
  );
}

export function lockAttendancePeriod(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<AttendancePeriodDto> {
  return call(
    session,
    `/v1/attendance/periods/${seg(id)}/lock`,
    AttendancePeriodDtoSchema,
    jsonInit('POST', body),
  );
}

export function requestPeriodReopen(
  session: Session,
  id: string,
  body: PeriodReopenRequestBody,
  idempotencyKey: string,
): Promise<AttendancePeriodDto> {
  return call(
    session,
    `/v1/attendance/periods/${seg(id)}/reopen-request`,
    AttendancePeriodDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
