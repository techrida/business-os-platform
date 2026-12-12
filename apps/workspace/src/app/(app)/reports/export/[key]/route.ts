import { apiFetch } from '@/lib/api';
import { listQuery, seg } from '@/lib/api-procurement';
import { jsonResponse, routeSession } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ key: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { key } = await params;
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(key))
    return jsonResponse({ error: { message: 'Report not found.' } }, 404);
  const sp = new URL(req.url).searchParams;
  const filters = Object.fromEntries(
    ['from', 'to', 'owner', 'source', 'currency', 'groupBy'].map((name) => [
      name,
      sp.get(name) ?? undefined,
    ]),
  );
  try {
    const res = await apiFetch(session, listQuery(`/v1/reports/${seg(key)}/export.csv`, filters));
    if (!res.ok)
      return jsonResponse(
        {
          error: {
            message:
              res.status === 403
                ? 'Your roles do not include exporting this report.'
                : res.status === 404
                  ? 'Report not found.'
                  : 'The export could not be made. Try again.',
          },
        },
        res.status === 403 || res.status === 404 ? res.status : 502,
      );
    return new Response(res.body, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition':
          res.headers.get('content-disposition') ?? `attachment; filename="${key}.csv"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch {
    return jsonResponse({ error: { message: 'The export could not be made. Try again.' } }, 502);
  }
}
