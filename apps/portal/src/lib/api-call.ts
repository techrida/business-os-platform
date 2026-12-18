import 'server-only';

import type { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

// Shared plumbing for portal BFF clients. Lives beside `api.ts`, not in it: tests that mock
// `@/lib/api` replace `apiFetch`, and defining `readBody` here keeps mocks working without
// `importOriginal`.

/**
 * One path segment from a caller-supplied id: encoded, so `/` can never add a segment. `.` and `..`
 * survive encoding and would climb out of the route, so they are refused (404).
 */
export function seg(id: string): string {
  if (id === '.' || id === '..') throw new ApiError(404, 'Invalid path segment');
  return encodeURIComponent(id);
}

export async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Calls the API and parses the answer with `schema`, returning both the parsed data and raw response.
 * A refusal throws `ApiError` with the API's status; a body that does not match the contract throws 502.
 */
export async function callWithResponse<T>(
  session: Pick<Session, 'accessToken'>,
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit = { method: 'GET' },
): Promise<{ data: T; res: Response }> {
  const res = await apiFetch(session, path, init);
  const body = await readBody(res);
  const label = `${init.method ?? 'GET'} ${path}`;
  if (!res.ok) throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  }
  return { data: parsed.data, res };
}

/**
 * Calls the API and parses the answer with `schema`. A refusal throws `ApiError` with the API's
 * status; a body that does not match the contract throws 502. The portal schemas are strict, so an
 * extra (internal) field fails the parse instead of reaching a page.
 */
export async function call<T>(
  session: Pick<Session, 'accessToken'>,
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit = { method: 'GET' },
): Promise<T> {
  return (await callWithResponse(session, path, schema, init)).data;
}

/** Reads a non-negative integer `X-Total-Count` header or throws 502 on contract drift. */
export function parseTotalCount(res: Response, label: string): number {
  const header = res.headers.get('x-total-count');
  const total = header !== null && /^\d+$/.test(header) ? Number(header) : Number.NaN;
  if (!Number.isSafeInteger(total)) {
    throw new ApiError(502, `${label} returned no valid X-Total-Count`, header);
  }
  return total;
}
