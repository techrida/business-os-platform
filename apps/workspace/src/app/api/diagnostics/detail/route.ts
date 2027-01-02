import { ActivityDetailQuerySchema } from '@bos/contracts';

import { jsonResponse } from '@/lib/bff';

import {
  parseRecordResponse,
  postDiagnostics,
  readJsonBody,
  requireDiagnosticsSession,
} from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  const ctx = await requireDiagnosticsSession(req, 'diagnostics.read');
  if (ctx instanceof Response) return ctx;
  const body = await readJsonBody(req, ActivityDetailQuerySchema);
  if (body instanceof Response) return body;
  const upstream = await postDiagnostics(ctx, '/v1/diagnostics/detail', body);
  const result = await parseRecordResponse(upstream);
  if (result instanceof Response) return result;
  return jsonResponse(result);
}
