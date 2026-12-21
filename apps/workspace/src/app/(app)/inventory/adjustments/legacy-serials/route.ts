import { listLegacySerials } from '@/lib/api-stock-adjustments';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Serial numbers on earlier confirmed receipts, for the opening-balance dialog. Same grant as the adjustment
 * screens; a GET that reads only what an opening-balance line may name.
 */
export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'inventory.adjustment.request'))
    return jsonResponse(
      { error: { message: 'Your roles do not include stock adjustments.' } },
      403,
    );
  const q = (new URL(req.url).searchParams.get('q') ?? '').trim().slice(0, 200);
  try {
    const { items } = await listLegacySerials(session, {
      q: q || undefined,
      limit: 100,
      offset: 0,
    });
    return jsonResponse({ serials: items });
  } catch (err) {
    return errorResponse(err);
  }
}
