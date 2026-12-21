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

export function jsonInit(method: string, body?: unknown, key?: string): RequestInit {
  return {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(key === undefined ? {} : { 'idempotency-key': key }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

type QueryScalar = string | number | boolean;

/** Appends defined query values to `path`, repeating the key for arrays. */
export function queryPath(
  path: string,
  query: Readonly<Record<string, QueryScalar | readonly QueryScalar[] | undefined>>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) params.append(key, String(item));
    else params.set(key, String(value));
  }
  return params.size ? `${path}?${params}` : path;
}

/** Like `queryPath`, but drops empty strings so blank filter inputs never travel as query params. */
export function listQuery(
  path: string,
  params: Record<string, string | number | readonly string[] | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (typeof value === 'object') {
      for (const item of value) if (item !== '') query.append(name, item);
    } else if (value !== '') query.set(name, String(value));
  }
  const text = query.toString();
  return text === '' ? path : `${path}?${text}`;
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

/** Like `callList`, but refuses a missing or non-numeric `X-Total-Count` header with 502. */
export async function callStrictList<T>(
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
  const header = res.headers.get('x-total-count');
  if (header === null || !/^\d+$/.test(header)) {
    throw new ApiError(502, `${label} returned no total`);
  }
  return { items: parsed.data, total: Number(header) };
}
