import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { templateCsv, templateXlsx } from '../_lib/import-view';

export const dynamic = 'force-dynamic';

/** The one master template: 18-column header and one example row, as CSV (default) or .xlsx. */
export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  try {
    const grants = await getGrants(session);
    if (!hasGrant(grants, 'customer.write') && !hasGrant(grants, 'vendor.write'))
      return jsonResponse(
        { error: { message: 'Your roles do not include importing parties.' } },
        403,
      );
  } catch (err) {
    return errorResponse(err);
  }
  const format = new URL(req.url).searchParams.get('format') ?? 'csv';
  if (format === 'xlsx') {
    const body = await templateXlsx();
    return new Response(new Uint8Array(body), {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'cache-control': 'no-store',
        'content-disposition': 'attachment; filename="parties-import-template.xlsx"',
        'x-content-type-options': 'nosniff',
      },
    });
  }
  if (format !== 'csv') return jsonResponse({ error: { message: 'Choose csv or xlsx.' } }, 400);
  return new Response(templateCsv(), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'cache-control': 'no-store',
      'content-disposition': 'attachment; filename="parties-import-template.csv"',
      'x-content-type-options': 'nosniff',
    },
  });
}
