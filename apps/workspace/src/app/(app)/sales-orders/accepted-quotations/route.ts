import { listQuotations } from '@/components/p2/quotations/api';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';

import { CONFIRMABLE, toConfirmOption } from '../_lib/confirm-options';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** How many matches one search lists; the person types more to narrow them. */
const SEARCH_LIMIT = 20;

/**
 * The confirm picker's search: `GET /sales-orders/accepted-quotations?q=` answers `{ options }`, the accepted quotations
 * with no confirmed order whose number, customer or owner match, as the signed-in user may read them (the API scopes
 * the list). Only someone who may confirm orders can ask. A failure is an error status the picker reports as such.
 */
export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('sales_order.confirm')) {
    return jsonResponse(
      { error: { message: 'Your roles do not include confirming sales orders.' } },
      403,
    );
  }
  const q = (new URL(req.url).searchParams.get('q') ?? '').trim().slice(0, 100);
  if (q === '') return jsonResponse({ options: [] });
  try {
    const [items, numberSystems] = await Promise.all([
      listQuotations(session, { ...CONFIRMABLE, q, limit: SEARCH_LIMIT }),
      getNumberSystems(),
    ]);
    return jsonResponse({ options: items.map((item) => toConfirmOption(item, numberSystems)) });
  } catch (err) {
    return errorResponse(err);
  }
}
