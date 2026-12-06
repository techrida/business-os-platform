import 'server-only';

import {
  BulkTimesheetDecisionResultSchema,
  CostRatePersonDtoSchema,
  EmployeeCostRateDtoSchema,
  ProjectDtoSchema,
  ProjectLabourRollupDtoSchema,
  TimesheetEntryDtoSchema,
  WorkdaySettingsDtoSchema,
  type BulkTimesheetDecisionBody,
  type BulkTimesheetDecisionResult,
  type CostRatePersonDto,
  type EmployeeCostRateDto,
  type EmployeeCostRateInput,
  type ListTimesheetEntriesQuery,
  type ProjectDto,
  type ProjectLabourRollupDto,
  type TimesheetEntryDto,
  type TimesheetEntryInput,
  type TimesheetStatus,
  type UpdateWorkdaySettingsBody,
  type WorkdaySettingsDto,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';
import { seg } from './api-call';

// The workspace's client of `/v1/timesheets` (US-210, US-211, D-P5-03, D-P5-07, D-P5-11). Every write takes the
// Idempotency-Key the API requires as an argument, so a missing key is a compile error rather than a 400.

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

function totalOf(res: Response, label: string, issues?: unknown): number {
  const header = res.headers.get('x-total-count');
  if (header === null || !/^\d+$/.test(header))
    throw new ApiError(502, `${label} returned no total`, issues);
  return Number(header);
}

// ------------------------------------------------------------------------------------------- settings

/** The organisation's workday (D-P5-03): 8.0 hours by default, version 0 until someone saves it. */
export function getWorkdaySettings(session: Session): Promise<WorkdaySettingsDto> {
  return call(session, '/v1/timesheets/settings', WorkdaySettingsDtoSchema);
}

export function updateWorkdaySettings(
  session: Session,
  body: UpdateWorkdaySettingsBody,
  idempotencyKey: string,
): Promise<WorkdaySettingsDto> {
  return call(
    session,
    '/v1/timesheets/settings',
    WorkdaySettingsDtoSchema,
    write('PUT', idempotencyKey, body),
  );
}

// ------------------------------------------------------------------------------------------- entries

export type TimesheetEntriesQuery = Partial<
  Omit<ListTimesheetEntriesQuery, 'status' | 'limit' | 'offset'>
> & {
  status?: readonly TimesheetStatus[] | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
};
export type TimesheetEntriesPage = { items: TimesheetEntryDto[]; total: number };

/** `GET /v1/timesheets/entries`: the caller's own entries, or every entry with `who: 'all'`. */
export async function listTimesheetEntries(
  session: Session,
  query: TimesheetEntriesQuery = {},
): Promise<TimesheetEntriesPage> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const v of value) params.append(key, String(v));
    else params.set(key, String(value));
  }
  const path = `/v1/timesheets/entries${params.size ? `?${params}` : ''}`;
  const { res, body } = await send(session, path);
  const parsed = z.array(TimesheetEntryDtoSchema).safeParse(body);
  const label = 'GET /v1/timesheets/entries';
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  return { items: parsed.data, total: totalOf(res, label) };
}

export function getTimesheetEntry(session: Session, id: string): Promise<TimesheetEntryDto> {
  return call(session, `/v1/timesheets/entries/${seg(id)}`, TimesheetEntryDtoSchema);
}

export function createTimesheetEntry(
  session: Session,
  entry: TimesheetEntryInput,
  idempotencyKey: string,
): Promise<TimesheetEntryDto> {
  return call(
    session,
    '/v1/timesheets/entries',
    TimesheetEntryDtoSchema,
    write('POST', idempotencyKey, entry),
  );
}

export function updateTimesheetEntry(
  session: Session,
  id: string,
  body: { expectedVersion: number; entry: TimesheetEntryInput },
  idempotencyKey: string,
): Promise<TimesheetEntryDto> {
  return call(
    session,
    `/v1/timesheets/entries/${seg(id)}`,
    TimesheetEntryDtoSchema,
    write('PATCH', idempotencyKey, body),
  );
}

export async function deleteTimesheetEntry(
  session: Session,
  id: string,
  expectedVersion: number | undefined,
  idempotencyKey: string,
): Promise<void> {
  const qs = expectedVersion === undefined ? '' : `?expectedVersion=${expectedVersion}`;
  await send(session, `/v1/timesheets/entries/${seg(id)}${qs}`, write('DELETE', idempotencyKey));
}

/** Submits entries for approval, all or none; each then locks until it is returned or rejected. */
export function submitTimesheetEntries(
  session: Session,
  entries: readonly { id: string; expectedVersion: number }[],
  idempotencyKey: string,
): Promise<TimesheetEntryDto[]> {
  return call(
    session,
    '/v1/timesheets/entries/submit',
    z.array(TimesheetEntryDtoSchema),
    write('POST', idempotencyKey, { entries }),
  );
}

/**
 * Bulk approve, return or reject (D-P5-11): one outcome per approval request. `idToken` goes in `x-bos-id-token` for
 * a step that needs a recent sign-in; without it such an item comes back `refused`.
 */
export function decideTimesheetEntries(
  session: Session,
  body: BulkTimesheetDecisionBody,
  idToken?: string,
): Promise<BulkTimesheetDecisionResult> {
  return call(session, '/v1/timesheets/decisions', BulkTimesheetDecisionResultSchema, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(idToken ? { 'x-bos-id-token': idToken } : {}),
    },
    body: JSON.stringify(body),
  });
}

/** Hours for the project's PM; cost and budget only for callers holding the cost and budget reads. */
export function getProjectLabour(
  session: Session,
  projectId: string,
): Promise<ProjectLabourRollupDto> {
  return call(
    session,
    `/v1/timesheets/projects/${seg(projectId)}/labour`,
    ProjectLabourRollupDtoSchema,
  );
}

/** The project statuses the API accepts time on (timesheets.rules.ts LOGGABLE_PROJECT_STATUSES). */
export const LOGGABLE_PROJECT_STATUSES = ['active', 'on_hold', 'awaiting_customer', 'uat'] as const;

/** Projects the caller can see in a status that takes time, unless the caller names other statuses. */
export async function listTimesheetProjects(
  session: Session,
  opts: { status?: readonly string[]; q?: string; limit?: number } = {},
): Promise<ProjectDto[]> {
  const params = new URLSearchParams();
  params.set('status', (opts.status ?? LOGGABLE_PROJECT_STATUSES).join(','));
  if (opts.q) params.set('q', opts.q);
  params.set('limit', String(opts.limit ?? 100));
  return call(session, `/v1/projects?${params}`, z.array(ProjectDtoSchema));
}

// ------------------------------------------------------------------------------------------- cost rates

/** One person's rate card, newest first as the API orders it. Needs `cost_rate.read`. */
export function listCostRates(session: Session, userId: string): Promise<EmployeeCostRateDto[]> {
  return call(
    session,
    `/v1/timesheets/cost-rates?userId=${seg(userId)}`,
    z.array(EmployeeCostRateDtoSchema),
  );
}

/** A new rate card row from a date; the person's open earlier row ends the day before. 409 on an overlap. */
export function createCostRate(
  session: Session,
  body: EmployeeCostRateInput,
  idempotencyKey: string,
): Promise<EmployeeCostRateDto> {
  return call(
    session,
    '/v1/timesheets/cost-rates',
    EmployeeCostRateDtoSchema,
    write('POST', idempotencyKey, body),
  );
}

/** Ends an open rate row today (Asia/Kathmandu), with a reason. */
export function endCostRate(
  session: Session,
  id: string,
  body: { expectedVersion: number; reason: string },
  idempotencyKey: string,
): Promise<EmployeeCostRateDto> {
  return call(
    session,
    `/v1/timesheets/cost-rates/${seg(id)}/end`,
    EmployeeCostRateDtoSchema,
    write('POST', idempotencyKey, body),
  );
}

/** Active staff for the cost rate picker, without a grant to the admin or memo directory. */
export function listCostRatePeople(session: Session): Promise<CostRatePersonDto[]> {
  return call(session, '/v1/timesheets/cost-rates/people', z.array(CostRatePersonDtoSchema));
}
