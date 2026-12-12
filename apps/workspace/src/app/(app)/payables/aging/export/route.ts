import { AGING_BUCKETS } from '@bos/contracts';

import { getPayablesAging } from '@/lib/api-payables-aging';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { csvDocument } from '@/lib/csv';
import { getGrants, hasGrant } from '@/lib/grants';

import { BUCKET_LABEL } from '../../../receivables/_lib/aging';
import { agingFilters } from '../../_lib/payables-aging';

export const dynamic = 'force-dynamic';
export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'ap.read'))
    return jsonResponse({ error: { message: 'Your roles do not include payables aging.' } }, 403);
  const params = new URL(req.url).searchParams;
  const filters = agingFilters(
    Object.fromEntries(
      [...params.keys()].map((k) => [
        k,
        params.getAll(k).length === 1 ? params.get(k)! : params.getAll(k),
      ]),
    ),
  );
  try {
    const report = await getPayablesAging(session, { ...filters, export: '1' });
    const csv = csvDocument([
      [
        'Vendor',
        'Currency',
        ...AGING_BUCKETS.map((b) => BUCKET_LABEL[b]),
        'Total open',
        'Advances',
        'Total open in NPR',
      ],
      ...report.rows.map((r) => [
        r.vendor.name,
        r.currency,
        ...AGING_BUCKETS.map((b) => r.buckets[b]),
        r.totalOpen,
        r.advances,
        r.totalOpenNpr,
      ]),
      ['Total in NPR', 'NPR', ...AGING_BUCKETS.map((b) => report.totalsNpr[b]), '', '', ''],
    ]);
    return new Response(csv, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="payables-aging-${report.asOf}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
