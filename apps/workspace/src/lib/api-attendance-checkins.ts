import 'server-only';

import {
  AttendanceCheckinDtoSchema,
  AttendanceConsentStateDtoSchema,
  AttendanceTodayDtoSchema,
  type AttachCheckinPhotoBody,
  type AttendanceCheckinDto,
  type AttendanceConsentStateDto,
  type AttendanceTodayDto,
  type CreateCheckinBody,
  type AcceptConsentBody,
} from '@bos/contracts';

import { call, jsonInit, seg } from './api-call';
import type { Session } from './session';

export function getAttendanceConsent(session: Session): Promise<AttendanceConsentStateDto> {
  return call(session, '/v1/attendance/consent', AttendanceConsentStateDtoSchema);
}

export function acceptAttendanceConsent(
  session: Session,
  body: AcceptConsentBody,
): Promise<AttendanceConsentStateDto> {
  return call(
    session,
    '/v1/attendance/consent/accept',
    AttendanceConsentStateDtoSchema,
    jsonInit('POST', body),
  );
}

export function withdrawAttendanceConsent(session: Session): Promise<AttendanceConsentStateDto> {
  return call(session, '/v1/attendance/consent/withdraw', AttendanceConsentStateDtoSchema, {
    method: 'POST',
  });
}

export function createCheckin(
  session: Session,
  body: CreateCheckinBody,
  idempotencyKey: string,
): Promise<AttendanceCheckinDto> {
  return call(
    session,
    '/v1/attendance/checkins',
    AttendanceCheckinDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function attachCheckinPhoto(
  session: Session,
  id: string,
  body: AttachCheckinPhotoBody,
): Promise<AttendanceCheckinDto> {
  return call(
    session,
    `/v1/attendance/checkins/${seg(id)}/photo`,
    AttendanceCheckinDtoSchema,
    jsonInit('POST', body),
  );
}

export function getAttendanceToday(session: Session): Promise<AttendanceTodayDto> {
  return call(session, '/v1/attendance/today', AttendanceTodayDtoSchema);
}
