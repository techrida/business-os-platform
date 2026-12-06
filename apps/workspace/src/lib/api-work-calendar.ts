import 'server-only';

import {
  CalendarDayDtoSchema,
  HolidayDtoSchema,
  HolidayYearDtoSchema,
  WeekendRuleDtoSchema,
  WorkingDaysDtoSchema,
  type CalendarDayDto,
  type CalendarRangeQuery,
  type CreateHolidayBody,
  type HolidayDto,
  type HolidayYearDto,
  type PutWeekendRuleBody,
  type UpdateHolidayBody,
  type WeekendRuleDto,
  type WorkingDaysDto,
  type WorkingDaysQuery,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

// The workspace's client of `/v1/work-calendar` (P7 unit H09; US-509): weekend rules, holidays by BS year,
// publishing a year, and working-day counts. The holiday create takes the Idempotency-Key the API requires.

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

/** A JSON body with no Idempotency-Key (the weekend save, a holiday edit and publishing take none). */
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

export function getCalendarDays(
  session: Session,
  range: CalendarRangeQuery,
): Promise<CalendarDayDto[]> {
  return call(session, `/v1/work-calendar/days${query(range)}`, z.array(CalendarDayDtoSchema));
}

export function getWorkingDays(session: Session, q: WorkingDaysQuery): Promise<WorkingDaysDto> {
  return call(session, `/v1/work-calendar/working-days${query(q)}`, WorkingDaysDtoSchema);
}

export function listWeekendRules(session: Session): Promise<WeekendRuleDto[]> {
  return call(session, '/v1/work-calendar/weekend-rules', z.array(WeekendRuleDtoSchema));
}

export function putWeekendRule(
  session: Session,
  body: PutWeekendRuleBody,
): Promise<WeekendRuleDto[]> {
  return call(
    session,
    '/v1/work-calendar/weekend-rules',
    z.array(WeekendRuleDtoSchema),
    json('PUT', body),
  );
}

export function getHolidayYear(session: Session, bsYear: number): Promise<HolidayYearDto> {
  return call(session, `/v1/work-calendar/holidays${query({ bsYear })}`, HolidayYearDtoSchema);
}

export function createHoliday(
  session: Session,
  body: CreateHolidayBody,
  idempotencyKey: string,
): Promise<HolidayDto> {
  return call(
    session,
    '/v1/work-calendar/holidays',
    HolidayDtoSchema,
    write('POST', idempotencyKey, body),
  );
}

export function updateHoliday(
  session: Session,
  id: string,
  body: UpdateHolidayBody,
): Promise<HolidayDto> {
  return call(
    session,
    `/v1/work-calendar/holidays/${seg(id)}`,
    HolidayDtoSchema,
    json('PATCH', body),
  );
}

export async function deleteHoliday(
  session: Session,
  id: string,
  expectedVersion: number,
): Promise<void> {
  await send(session, `/v1/work-calendar/holidays/${seg(id)}${query({ expectedVersion })}`, {
    method: 'DELETE',
  });
}

/** R-78: the year travels in the body, never in the path. */
export function publishHolidayYear(session: Session, bsYear: number): Promise<HolidayYearDto> {
  return call(
    session,
    '/v1/work-calendar/years/publish',
    HolidayYearDtoSchema,
    json('POST', { bsYear }),
  );
}
