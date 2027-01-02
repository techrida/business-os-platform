import 'server-only';

import { ActivityRecordSchema, type ActivityRecord, type ActivitySearchResponse } from '@bos/contracts';
import { z } from 'zod';

import { apiFetch } from '@/lib/api';
import { readIdToken } from '@/lib/api-me';
import { isSameOrigin, jsonResponse, readBounded, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import type { Session } from '@/lib/session';
import { SessionUnavailableError, sessionUnavailableResponse } from '@/lib/session-unavailable';

const MAX_BODY_BYTES = 16_384;

export const STEP_UP_MESSAGE = 'Sign in again to view diagnostics. A recent sign-in is required.';
export const PERMISSION_MESSAGE =
  "You don't have permission to use diagnostics. This needs Founder diagnostics permission, explicit operator enrollment and a recent sign-in.";
export const UNAVAILABLE_MESSAGE =
  'Diagnostics are unavailable right now. The diagnostics store or access audit may be offline.';
export const EXPORT_TOO_LARGE_MESSAGE =
  'The export is too large (limit 5,000 rows or 5 MiB). Narrow the filters and try again.';
export const EXPORT_FAILED_MESSAGE = 'The export could not be made. Try again.';

export const DiagnosticsAlertSchema = z.object({
  rule: z.string(),
  severity: z.string(),
  surface: z.string(),
  release: z.string(),
  summary: z.string(),
});

export interface DiagnosticsAlert {
  rule: string;
  severity: string;
  surface: string;
  release: string;
  summary: string;
}

export const DiagnosticsSearchResponseSchema = z.object({
  items: z.array(ActivityRecordSchema),
  nextCursor: z.string().nullable(),
  truncated: z.boolean(),
  alerts: z.array(DiagnosticsAlertSchema).optional(),
});

export interface DiagnosticsSearchResult extends ActivitySearchResponse {
  alerts: DiagnosticsAlert[];
}

export const DiagnosticsPolicyResponseSchema = z.object({
  ok: z.boolean(),
  policy: z.object({
    mode: z.string(),
    policy: z.number(),
    expiresAtMs: z.number(),
    disabled: z.boolean().optional(),
  }),
});

export interface DiagnosticsContext {
  session: Session;
  idToken: string | undefined;
}

export async function requireDiagnosticsSession(
  req: Request,
  permission: 'diagnostics.read' | 'diagnostics.export' | 'diagnostics.manage',
): Promise<DiagnosticsContext | Response> {
  if (!isSameOrigin(req)) {
    return jsonResponse({ error: { message: 'This request did not come from the workspace.' } }, 403);
  }
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), permission)) {
    return jsonResponse({ error: { code: 'forbidden', message: PERMISSION_MESSAGE } }, 403);
  }
  let idToken: string | undefined;
  try {
    idToken = await readIdToken(session);
  } catch (err) {
    if (err instanceof SessionUnavailableError) return sessionUnavailableResponse();
    throw err;
  }
  return { session, idToken };
}

export async function readJsonBody<S extends z.ZodType>(
  req: Request,
  schema: S,
): Promise<z.infer<S> | Response> {
  const raw = await readBounded(req, MAX_BODY_BYTES);
  if (raw === null) {
    return jsonResponse({ error: { message: 'The request is too large.' } }, 413);
  }
  let body: unknown;
  try {
    const text = new TextDecoder().decode(raw);
    body = JSON.parse(text);
  } catch {
    return jsonResponse({ error: { message: 'The request could not be read.' } }, 400);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: { message: 'Check the filters and try again.' } }, 400);
  }
  return parsed.data;
}

export async function postDiagnostics(
  ctx: DiagnosticsContext,
  path: string,
  body: unknown,
): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (ctx.idToken) headers['x-bos-id-token'] = ctx.idToken;
  try {
    return await apiFetch(ctx.session, path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  } catch {
    return jsonResponse(
      { error: { code: 'unavailable', message: UNAVAILABLE_MESSAGE } },
      502,
    );
  }
}

interface UpstreamError {
  code: string | null;
  message: string | null;
}

export async function readUpstreamError(res: Response): Promise<UpstreamError> {
  try {
    const text = await res.text();
    if (text === '') return { code: null, message: null };
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as Record<string, unknown>;
      const nested =
        typeof record.error === 'object' && record.error !== null
          ? (record.error as Record<string, unknown>)
          : null;
      const code =
        typeof nested?.code === 'string'
          ? nested.code
          : typeof record.code === 'string'
            ? record.code
            : null;
      const message =
        typeof nested?.message === 'string'
          ? nested.message
          : typeof record.message === 'string'
            ? record.message
            : null;
      return { code, message };
    }
    return { code: null, message: null };
  } catch {
    return { code: null, message: null };
  }
}

export async function diagnosticsErrorResponse(
  res: Response,
  fallbackMessage = UNAVAILABLE_MESSAGE,
): Promise<Response> {
  const upstream = await readUpstreamError(res);
  if (res.status === 401 && upstream.code === 'step_up_required') {
    return jsonResponse(
      { error: { code: 'step_up_required', message: STEP_UP_MESSAGE } },
      401,
    );
  }
  if (res.status === 403) {
    return jsonResponse({ error: { code: 'forbidden', message: PERMISSION_MESSAGE } }, 403);
  }
  if (res.status === 404) {
    return jsonResponse({ error: { code: 'not_found', message: 'Event not found.' } }, 404);
  }
  if (res.status === 413) {
    return jsonResponse(
      { error: { code: 'export_too_large', message: EXPORT_TOO_LARGE_MESSAGE } },
      413,
    );
  }
  if (res.status === 400) {
    if (upstream.message?.toLowerCase().includes('cursor')) {
      return jsonResponse(
        {
          error: {
            code: 'cursor_expired',
            message: 'This page of results expired. Reload from the newest events.',
          },
        },
        400,
      );
    }
    return jsonResponse(
      {
        error: {
          code: 'bad_request',
          message: 'The diagnostics query could not be run. Check the filters and try again.',
        },
      },
      400,
    );
  }
  if (res.status === 503) {
    return jsonResponse({ error: { code: 'unavailable', message: UNAVAILABLE_MESSAGE } }, 503);
  }
  return jsonResponse({ error: { code: 'unavailable', message: fallbackMessage } }, 502);
}

export async function parseRecordResponse(res: Response): Promise<ActivityRecord | Response> {
  if (!res.ok) return diagnosticsErrorResponse(res);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return jsonResponse({ error: { code: 'unavailable', message: UNAVAILABLE_MESSAGE } }, 502);
  }
  const parsed = ActivityRecordSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: { code: 'unavailable', message: UNAVAILABLE_MESSAGE } }, 502);
  }
  return parsed.data;
}

export async function parseSearchResponse(res: Response): Promise<DiagnosticsSearchResult | Response> {
  if (!res.ok) return diagnosticsErrorResponse(res);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return jsonResponse({ error: { code: 'unavailable', message: UNAVAILABLE_MESSAGE } }, 502);
  }
  const parsed = DiagnosticsSearchResponseSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: { code: 'unavailable', message: UNAVAILABLE_MESSAGE } }, 502);
  }
  return {
    items: parsed.data.items,
    nextCursor: parsed.data.nextCursor,
    truncated: parsed.data.truncated,
    alerts: parsed.data.alerts ?? [],
  };
}
