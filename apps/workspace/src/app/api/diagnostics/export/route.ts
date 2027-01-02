import { ActivitySearchQuerySchema } from '@bos/contracts';

import {
  EXPORT_FAILED_MESSAGE,
  diagnosticsErrorResponse,
  postDiagnostics,
  readJsonBody,
  requireDiagnosticsSession,
} from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FILENAME = 'attachment; filename="diagnostics-export.jsonl"';

export async function POST(req: Request): Promise<Response> {
  const ctx = await requireDiagnosticsSession(req, 'diagnostics.export');
  if (ctx instanceof Response) return ctx;
  const body = await readJsonBody(req, ActivitySearchQuerySchema);
  if (body instanceof Response) return body;
  const upstream = await postDiagnostics(ctx, '/v1/diagnostics/export', body);
  if (!upstream.ok) return diagnosticsErrorResponse(upstream, EXPORT_FAILED_MESSAGE);
  const headers = new Headers({
    'content-type': 'application/x-ndjson; charset=utf-8',
    'cache-control': 'private, no-store',
    'content-disposition': upstream.headers.get('content-disposition') ?? FILENAME,
    'x-content-type-options': 'nosniff',
  });
  const truncated = upstream.headers.get('x-bos-export-truncated');
  if (truncated !== null) headers.set('x-bos-export-truncated', truncated);
  return new Response(upstream.body, { status: 200, headers });
}
