import { ProcurementReportExportQuerySchema } from '@bos/contracts';

import { exportProcurementReportCsv } from '@/lib/api-procurement-reports';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { reportPageOf } from '../../_lib/model';

export const dynamic = 'force-dynamic';

/**
 * The CSV of one procurement report with the filters in the URL and every matching row. Needs
 * `procurement.report.read`; an unknown report name is a 404 and a bad filter a 400, both before any API read.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ name: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  const meta = reportPageOf((await params).name);
  if (meta === undefined) return jsonResponse({ error: { message: 'Unknown report.' } }, 404);
  if (!(await getPermissionCheck(session))('procurement.report.read'))
    return jsonResponse(
      { error: { message: 'Your roles do not include procurement reports.' } },
      403,
    );

  const search = new URL(req.url).searchParams;
  const one = (name: string): string | undefined => {
    const value = search.get(name);
    return value === null || value === '' ? undefined : value;
  };
  // An empty filter is left out of the query rather than sent as undefined.
  const from = one('from');
  const to = one('to');
  const vendorId = one('vendorId');
  const projectId = one('projectId');
  const status = search.getAll('status').filter((value) => value !== '');
  const query = ProcurementReportExportQuerySchema.safeParse({
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(vendorId !== undefined ? { vendorId } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
    ...(status.length > 0 ? { status } : {}),
  });
  if (!query.success) return jsonResponse({ error: { message: 'Choose valid filters.' } }, 400);

  try {
    const body = await exportProcurementReportCsv(session, meta.name, query.data);
    return new Response(body, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="${meta.name}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
