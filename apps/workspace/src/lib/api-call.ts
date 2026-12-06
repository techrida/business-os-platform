import 'server-only';

import { z } from 'zod';

import { ApiError, apiFetch, readBody } from './api';
import type { Session } from './session';

// The plumbing every typed `lib/api-*.ts` client shares. It lives beside `api.ts`, not in it: tests that mock
// `@/lib/api` replace `apiFetch`, and only a caller in another module sees that replacement.

/**
 * One path segment from a caller-supplied id: encoded, so `/` can never add a segment. `.` and `..` survive encoding
 * and would climb out of the route, so they are refused; no resource has either as its id (404).
 */
export function seg(id: string): string {
  if (id === '.' || id === '..') throw new ApiError(404, 'Invalid path segment');
  return encodeURIComponent(id);
}

export async function call<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const res = await apiFetch(session, path, init);
  const body = await readBody(res);
  const label = `${init?.method ?? 'GET'} ${path.split('?')[0] ?? path}`;
  if (!res.ok) throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    // 502: the upstream answered, but not with the shape the contract promises.
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  }
  return parsed.data;
}

export function jsonInit(method: string, body: unknown, key: string): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(body),
  };
}

/**
 * A list endpoint that answers a bare array plus `X-Total-Count` (all matches, not just this page). A missing or
 * unreadable header falls back to the row count, so a page never claims more rows than it can show.
 */
export async function callList<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
): Promise<{ items: T[]; total: number }> {
  const res = await apiFetch(session, path);
  const body = await readBody(res);
  const label = `GET ${path.split('?')[0] ?? path}`;
  if (!res.ok) throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  const parsed = z.array(schema).safeParse(body);
  if (!parsed.success) {
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  }
  const header = Number(res.headers.get('x-total-count'));
  const total =
    Number.isInteger(header) && header >= parsed.data.length ? header : parsed.data.length;
  return { items: parsed.data, total };
}
