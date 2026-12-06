// The audit log CSV: Export CSV fetches this route, which posts the page's filters to POST /v1/audit/exports and
// streams the API's file back. A refusal is one plain sentence, because the export button shows it as it is.
import { ApiError } from '@/lib/api';
import { exportAuditCsv } from '@/lib/api-audit';
import { routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { readAuditFilters, toExportRequest } from '../_lib/filters';

export const dynamic = 'force-dynamic';

const REFUSAL = 'Your roles do not include exporting the audit log.';

function plain(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  // Live grants (GET /v1/me), as the page's button is gated on, not the role defaults.
  if (!hasGrant(await getGrants(session), 'audit.export')) return plain(403, REFUSAL);
  const filters = readAuditFilters(Object.fromEntries(new URL(req.url).searchParams));
  try {
    const res = await exportAuditCsv(session, toExportRequest(filters));
    const headers = new Headers({
      'content-type': 'text/csv; charset=utf-8',
      'cache-control': 'no-store',
      'content-disposition':
        res.headers.get('content-disposition') ?? 'attachment; filename="audit-log.csv"',
      'x-content-type-options': 'nosniff',
    });
    if (res.headers.get('x-bos-export-truncated') === 'true') {
      headers.set('x-bos-export-truncated', 'true');
    }
    return new Response(res.body, { headers });
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) return plain(403, REFUSAL);
    return plain(502, 'The export could not be made. Try again.');
  }
}
