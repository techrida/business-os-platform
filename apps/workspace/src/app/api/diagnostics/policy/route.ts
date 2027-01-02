import { ActivityPolicyUpdateSchema } from '@bos/contracts';

import { jsonResponse } from '@/lib/bff';

import {
  DiagnosticsPolicyResponseSchema,
  diagnosticsErrorResponse,
  postDiagnostics,
  readJsonBody,
  requireDiagnosticsSession,
  UNAVAILABLE_MESSAGE,
} from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  const ctx = await requireDiagnosticsSession(req, 'diagnostics.manage');
  if (ctx instanceof Response) return ctx;
  const body = await readJsonBody(req, ActivityPolicyUpdateSchema);
  if (body instanceof Response) return body;
  const upstream = await postDiagnostics(ctx, '/v1/diagnostics/policy', body);
  if (!upstream.ok) return diagnosticsErrorResponse(upstream);
  let json: unknown;
  try {
    json = await upstream.json();
  } catch {
    return jsonResponse({ error: { code: 'unavailable', message: UNAVAILABLE_MESSAGE } }, 502);
  }
  const parsed = DiagnosticsPolicyResponseSchema.safeParse(json);
  if (!parsed.success) {
    return jsonResponse({ error: { code: 'unavailable', message: UNAVAILABLE_MESSAGE } }, 502);
  }
  return jsonResponse(parsed.data);
}
