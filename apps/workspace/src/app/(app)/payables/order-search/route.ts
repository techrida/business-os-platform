import { z } from 'zod';

import { searchBillableOrders } from '@/lib/api-payables-orders';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { PO_STATUS_LABEL } from '../../procurement/orders/_lib/model';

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
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get('q') ?? '').trim().slice(0, 100);
  const vendorId = searchParams.get('vendorId') ?? '';
  if (q.length < 2 || !z.guid().safeParse(vendorId).success) return jsonResponse({ orders: [] });
  try {
    const rows = await searchBillableOrders(session, { vendorId, q });
    return jsonResponse({
      orders: rows.map((o) => ({
        id: o.id,
        label: `${o.number} · ${PO_STATUS_LABEL[o.status].text}`,
      })),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
