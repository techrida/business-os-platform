import { ActivitySearchQuerySchema } from '@bos/contracts';

import { jsonResponse } from '@/lib/bff';

import {
  parseSearchResponse,
  postDiagnostics,
  readJsonBody,
  requireDiagnosticsSession,
} from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  const ctx = await requireDiagnosticsSession(req, 'diagnostics.read');
  if (ctx instanceof Response) return ctx;
  const body = await readJsonBody(req, ActivitySearchQuerySchema);
  if (body instanceof Response) return body;
  const upstream = await postDiagnostics(ctx, '/v1/diagnostics/search', body);
  const result = await parseSearchResponse(upstream);
  if (result instanceof Response) return result;
  return jsonResponse(result);
}
