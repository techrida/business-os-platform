import { listCatalogItems, type ItemListParams } from '@/lib/api-catalogue';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ONLY: Record<string, Partial<ItemListParams>> = {
  sold: { isSold: true },
  purchased: { isPurchased: true },
  stock: { itemType: ['stock'] },
};

/**
 * Active items whose code or name matches `?q=`, for the item picker. `?only=` narrows to items that are sold,
 * purchased or stocked. Needs `catalogue.read`. A GET that changes nothing.
 */
export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'catalogue.read'))
    return jsonResponse({ error: { message: 'Your roles do not include the item list.' } }, 403);
  const url = new URL(req.url).searchParams;
  const q = (url.get('q') ?? '').trim().slice(0, 200);
  const only = ONLY[url.get('only') ?? ''] ?? {};
  try {
    const result = await listCatalogItems(session, {
      ...(q === '' ? {} : { q }),
      ...only,
      status: ['active'],
      limit: 20,
      offset: 0,
    });
    // Only what the picker shows and hands back: no prices or stock leave through this route.
    const items = result.items.map((i) => ({
      id: i.id,
      code: i.code,
      name: i.name,
      itemType: i.itemType,
      tracking: i.tracking,
      unitCode: i.unitCode,
    }));
    return jsonResponse({ items });
  } catch (err) {
    return errorResponse(err);
  }
}
