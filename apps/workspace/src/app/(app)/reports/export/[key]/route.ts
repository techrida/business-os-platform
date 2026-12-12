import { apiFetch } from '@/lib/api';
import { listQuery, seg } from '@/lib/api-procurement';
import { jsonResponse, routeSession } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const KEY = /^[a-z][a-z0-9_]{1,39}$/;
const FILTER_KEYS = ['from', 'to', 'owner', 'source', 'currency', 'groupBy'] as const;

/** Downloads a report as CSV through the session, so no token ever reaches the browser. */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ key: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;

  const { key } = await params;
  if (!KEY.test(key)) return jsonResponse({ error: { message: 'Report not found.' } }, 404);

  const search = new URL(req.url).searchParams;
  const filters: Record<string, string> = {};
  for (const name of FILTER_KEYS) {
    const value = search.get(name);
    if (value !== null) filters[name] = value;
  }

  const res = await apiFetch(session, listQuery(`/v1/reports/${seg(key)}/export.csv`, filters));
  if (!res.ok) {
    const status = res.status === 403 || res.status === 404 ? res.status : 502;
    const message =
      res.status === 403
        ? 'Your roles do not include exporting this report.'
        : res.status === 404
          ? 'Report not found.'
          : 'The export could not be made. Try again.';
    return jsonResponse({ error: { message } }, status);
  }

  return new Response(res.body, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition':
        res.headers.get('content-disposition') ?? `attachment; filename="${key}.csv"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
