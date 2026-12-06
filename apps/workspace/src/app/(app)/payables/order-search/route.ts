import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The billable orders of one vendor whose number contains `?q=`, for the order picker of a new bill when the page's
 * list of orders is full (more than ORDER_PICKER_LIMIT). Same grant as the new-bill page.
 */
export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'payables.bill.enter'))
    return jsonResponse({ error: { message: 'Your roles do not allow keying in bills.' } }, 403);
  void req;
  throw new Error('not implemented');
}
