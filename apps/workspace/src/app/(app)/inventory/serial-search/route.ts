import { listStockSerials } from '@/lib/api-serials';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The in-stock units of one item (at one location when given), for the serial picker of a stock form. Same grant as
 * the Serials and batches page. A GET that answers only id and serial number.
 */
export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'inventory.stock.read'))
    return jsonResponse({ error: { message: 'Your roles do not include stock.' } }, 403);
  const params = new URL(req.url).searchParams;
  const itemId = params.get('itemId') ?? '';
  if (!UUID.test(itemId)) return jsonResponse({ serials: [] });
  const locationId = params.get('locationId') ?? '';
  const q = (params.get('q') ?? '').trim().slice(0, 200);
  try {
    const { items } = await listStockSerials(session, {
      itemId,
      locationId: locationId || undefined,
      status: ['in_stock'],
      q: q || undefined,
      limit: 100,
      offset: 0,
    });
    return jsonResponse({ serials: items.map((s) => ({ id: s.id, serialNo: s.serialNo })) });
  } catch (err) {
    return errorResponse(err);
  }
}
