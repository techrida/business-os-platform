import { ErrorBodySchema } from '@bos/contracts';
import { z } from 'zod';

import { ApiError } from '@/lib/api';
import {
  errorResponse,
  forbiddenOrigin,
  isSameOrigin,
  jsonResponse,
  routeSession,
} from '@/lib/bff';
import type { GetSessionOptions, Session } from '@/lib/session';

export const isUuid = (value: string) => z.guid().safeParse(value).success;
export const bad = (message: string, status = 400) => jsonResponse({ error: { message } }, status);

export class RouteRejection extends Error {
  readonly response: Response;

  constructor(message: string, status = 400) {
    super(message);
    this.response = bad(message, status);
  }
}

export function pmErrorResponse(err: unknown): Response {
  if (err instanceof RouteRejection) return err.response;
  if (err instanceof Response) return err;
  if (err instanceof ApiError && (err.status === 409 || err.status === 422)) {
    const parsed = ErrorBodySchema.safeParse(err.body);
    if (parsed.success)
      return jsonResponse(
        { error: { ...parsed.data.error, reload: err.status === 409 } },
        err.status,
      );
  }
  return errorResponse(err);
}

export async function parseBody<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await req.json().catch(() => {
    throw new RouteRejection('Malformed JSON.');
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new RouteRejection('Invalid request body.');
  return parsed.data;
}

export function parseQuery<T>(req: Request, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new RouteRejection('Invalid query parameters.');
  return parsed.data;
}

export async function pmRoute<P extends Record<string, string>>(
  req: Request,
  params: Promise<P>,
  status: number,
  action: (session: Session, params: P) => Promise<unknown>,
  options: GetSessionOptions = { slide: true },
): Promise<Response> {
  if (req.method !== 'GET' && !isSameOrigin(req)) return forbiddenOrigin();
  const ids = await params;
  if (!Object.values(ids).every(isUuid)) return bad('Invalid id.');
  const session = await routeSession(options);
  if (session instanceof Response) return session;
  try {
    const result = await action(session, ids);
    return status === 204
      ? new Response(null, { status, headers: { 'cache-control': 'no-store' } })
      : jsonResponse(result, status);
  } catch (err) {
    return pmErrorResponse(err);
  }
}
