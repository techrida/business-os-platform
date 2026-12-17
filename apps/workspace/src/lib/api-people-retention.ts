import 'server-only';

import {
  PeopleGoLiveDtoSchema,
  RetentionRunDtoSchema,
  RetentionStatusDtoSchema,
  type PeopleGoLiveDto,
  type RetentionRunDto,
  type RetentionStatusDto,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

// The workspace's client of `/v1/people/retention` (P7 H05). Saving a period goes through `putSetting`.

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

function totalOf(res: Response, label: string, issues?: unknown): number {
  const header = res.headers.get('x-total-count');
  if (header === null || !/^\d+$/.test(header))
    throw new ApiError(502, `${label} returned no total`, issues);
  return Number(header);
}

/** The six data classes with their period, saved version and last run. */
export function getRetentionStatus(session: Session): Promise<RetentionStatusDto> {
  return call(session, '/v1/people/retention/status', RetentionStatusDtoSchema);
}

/** Past run rows, newest first, with the match count from `x-total-count`. */
export async function listRetentionRuns(
  session: Session,
  query: { limit?: number; offset?: number } = {},
): Promise<{ items: RetentionRunDto[]; total: number }> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const path = `/v1/people/retention/runs${params.size ? `?${params}` : ''}`;
  const { res, body } = await send(session, path);
  const label = 'GET /v1/people/retention/runs';
  const parsed = z.array(RetentionRunDtoSchema).safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  return { items: parsed.data, total: totalOf(res, label) };
}

/** The People go-live checklist of the entity (GET /v1/people/go-live). */
export function getPeopleGoLive(session: Session): Promise<PeopleGoLiveDto> {
  return call(session, '/v1/people/go-live', PeopleGoLiveDtoSchema);
}
