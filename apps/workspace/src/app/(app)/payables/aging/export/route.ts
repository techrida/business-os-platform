import { CURRENCIES, type Currency } from '@bos/contracts';

import { isGuid } from '@/components/p2/customers/format';
import { getPayablesAging } from '@/lib/api-payables-aging';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { csvDocument } from '@/lib/csv';
import { getGrants, hasGrant } from '@/lib/grants';

import { PAYABLE_AGING_BUCKETS } from '../../_lib/payables-aging';

export const dynamic = 'force-dynamic';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const HEADER = [
  'Vendor',
  'Currency',
  'Not yet due',
  '1 to 30 days',
  '31 to 60 days',
  '61 to 90 days',
  'Over 90 days',
  'Total open',
  'Advances',
  'Total open in NPR',
];

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  // Live grants (GET /v1/me), as the aging page is gated on, not the role defaults.
  if (!hasGrant(await getGrants(session), 'ap.read'))
    return jsonResponse({ error: { message: 'Your roles do not include payables aging.' } }, 403);
  const params = new URL(req.url).searchParams;
  // The same four filters the page accepts; an invalid value is ignored rather than refused.
  const asOf = params.get('asOf');
  const currency = params.get('currency');
  const vendorId = params.get('vendorId');
  const projectId = params.get('projectId');
  try {
    const report = await getPayablesAging(session, {
      ...(asOf !== null && DATE.test(asOf) ? { asOf } : {}),
      ...(currency !== null && (CURRENCIES as readonly string[]).includes(currency)
        ? { currency: currency as Currency }
        : {}),
      ...(vendorId !== null && isGuid(vendorId) ? { vendorId } : {}),
      ...(projectId !== null && isGuid(projectId) ? { projectId } : {}),
      export: '1',
    });
    const rows = [
      HEADER,
      ...report.rows.map((row) => [
        row.vendor.name,
        row.currency,
        ...PAYABLE_AGING_BUCKETS.map((bucket) => row.buckets[bucket]),
        row.totalOpen,
        row.advances,
        row.totalOpenNpr,
      ]),
      [
        'Total in NPR',
        'NPR',
        ...PAYABLE_AGING_BUCKETS.map((bucket) => report.totalsNpr[bucket]),
        '',
        '',
        '',
      ],
    ];
    return new Response(csvDocument(rows), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="payables-aging-${report.asOf}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
