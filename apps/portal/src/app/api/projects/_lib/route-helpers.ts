import { ApiError } from '@/lib/api';
import { extractApiErrorMessage, isUuid } from '@/lib/api-projects';
import { getEnv } from '@/lib/env';
import { getSession, type Session } from '@/lib/session';
import { SessionUnavailableError, SESSION_UNAVAILABLE_MESSAGE } from '@/lib/session-unavailable';

class BodyTooLargeError extends Error {}

export function jsonReply(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

export function requireSameOrigin(req: Request): Response | null {
  return req.headers.get('origin') === new URL(getEnv().PORTAL_PUBLIC_URL).origin
    ? null
    : jsonReply({ error: 'Forbidden.' }, 403);
}

function unavailable(message: string): Response {
  const response = jsonReply({ error: message }, 503);
  response.headers.set('retry-after', '1');
  return response;
}

export async function requireCustomerSession(): Promise<Session | Response> {
  try {
    const session = await getSession();
    if (!session) return jsonReply({ error: 'Please sign in.' }, 401);
    if (session.orgKind !== 'customer') return jsonReply({ error: 'Not found.' }, 404);
    return session;
  } catch (err) {
    if (err instanceof SessionUnavailableError) return unavailable(SESSION_UNAVAILABLE_MESSAGE);
    throw err;
  }
}

export function apiErrorReply(err: unknown, fallback: string): Response {
  if (err instanceof BodyTooLargeError) {
    return jsonReply({ error: 'This request is too long. Shorten the text and try again.' }, 413);
  }
  if (!(err instanceof ApiError)) return jsonReply({ error: fallback }, 502);
  switch (err.status) {
    case 400:
    case 409:
    case 422:
      return jsonReply(
        {
          error: extractApiErrorMessage(
            err,
            err.status === 400 ? 'Please check the submitted fields.' : fallback,
          ),
        },
        err.status,
      );
    case 401:
      return jsonReply({ error: 'Please sign in.' }, 401);
    case 403:
      return jsonReply({ error: 'You do not have permission to do that.' }, 403);
    case 404:
      return jsonReply({ error: 'Not found.' }, 404);
    case 413:
      return jsonReply({ error: 'The file is too large. Choose a file up to 25 MB.' }, 413);
    case 415:
      return jsonReply({ error: 'This file type is not supported.' }, 415);
    case 503:
      return unavailable('This service is busy. Please try again in a moment.');
    default:
      return jsonReply({ error: fallback }, 502);
  }
}

export async function customerRoute(
  mutation: Request | null,
  ids: string[],
  fallback: string,
  action: (session: Session) => Promise<unknown>,
  adminOnly = false,
): Promise<Response> {
  if (mutation) {
    const refusal = requireSameOrigin(mutation);
    if (refusal) return refusal;
  }
  try {
    const session = await requireCustomerSession();
    if (session instanceof Response) return session;
    if (!ids.every(isUuid)) return jsonReply({ error: 'Not found.' }, 404);
    if (adminOnly && !session.roles.includes('customer_admin')) {
      return jsonReply({ error: 'Only a company administrator can manage users.' }, 403);
    }
    const result = await action(session);
    return result instanceof Response ? result : jsonReply(result, 200);
  } catch (err) {
    return apiErrorReply(err, fallback);
  }
}

function invalidInput(message: string): never {
  throw new ApiError(400, message, { message });
}

/** Same as the API's own JSON body limit (apps/api BODY_LIMIT); larger bodies never reach it. */
export const MAX_JSON_BODY_BYTES = 16 * 1024;

function tooLarge(): never {
  throw new BodyTooLargeError();
}

async function readCapped(req: Request): Promise<string> {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_JSON_BODY_BYTES) tooLarge();
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_JSON_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readBody(req: Request): Promise<unknown> {
  const text = await readCapped(req);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return invalidInput('The request body must be JSON.');
  }
}

export function idempotencyKey(req: Request): string {
  const key = req.headers.get('idempotency-key');
  if (!key || !/^[\x20-\x7e]{1,200}$/.test(key)) {
    return invalidInput('A valid idempotency key is required.');
  }
  return key;
}
