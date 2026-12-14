import { csvDocument } from '@/lib/csv';
import { exportAssets } from '@/lib/api-assets';
import { jsonResponse, routeSession, errorResponse } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { todayInKathmandu } from '../../settings/format';
export const dynamic = 'force-dynamic';
export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'asset.read'))
    return jsonResponse({ error: { message: 'Your roles do not include fixed assets.' } }, 403);
  const p = new URL(req.url).searchParams;
  try {
    const items = await exportAssets(session, {
      status: (p.get('status') || undefined) as 'draft' | 'active' | 'disposed' | undefined,
      assetClassId: p.get('assetClassId') || undefined,
      holderKind: (p.get('holderKind') || undefined) as
        'employee' | 'department' | 'location' | undefined,
      q: p.get('q') || undefined,
    });
    const rows = [
      [
        'Number',
        'Name',
        'Class',
        'Status',
        'Acquired',
        'In use since',
        'Cost',
        'Opening depreciation',
        'Net value',
        'Serial number',
        'Holder',
        'Location',
      ],
      ...items.map((a) => [
        a.number,
        a.name,
        a.assetClassName,
        a.status,
        a.acquiredOn,
        a.inServiceOn,
        a.cost,
        a.openingAccumulated,
        a.netBookValueNpr,
        a.serialNo,
        a.holderLabel,
        a.location,
      ]),
    ];
    return new Response(csvDocument(rows), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="fixed-assets-${todayInKathmandu()}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
