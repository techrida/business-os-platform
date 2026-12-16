import { InventoryReportExportQuerySchema } from '@bos/contracts';

import { exportInventoryReportCsv } from '@/lib/api-inventory-reports';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { reportPageOf } from '../../_lib/model';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ name: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  const meta = reportPageOf((await params).name);
  if (meta === undefined) return jsonResponse({ error: { message: 'Unknown report.' } }, 404);
  if (!(await getPermissionCheck(session))('inventory.report.read')) {
    return jsonResponse(
      { error: { message: 'Your roles do not include inventory reports.' } },
      403,
    );
  }

  const search = new URL(req.url).searchParams;
  const one = (name: string): string | undefined => {
    const value = search.get(name);
    return value === null || value === '' ? undefined : value;
  };
  const warehouseId = search.getAll('warehouseId').filter((value) => value !== '');
  const categoryId = search.getAll('categoryId').filter((value) => value !== '');
  const query = InventoryReportExportQuerySchema.safeParse({
    ...(one('asOf') !== undefined ? { asOf: one('asOf') } : {}),
    ...(one('from') !== undefined ? { from: one('from') } : {}),
    ...(one('to') !== undefined ? { to: one('to') } : {}),
    ...(one('itemId') !== undefined ? { itemId: one('itemId') } : {}),
    ...(one('withinDays') !== undefined ? { withinDays: one('withinDays') } : {}),
    ...(warehouseId.length > 0 ? { warehouseId } : {}),
    ...(categoryId.length > 0 ? { categoryId } : {}),
  });
  if (!query.success) return jsonResponse({ error: { message: 'Choose valid filters.' } }, 400);

  try {
    const body = await exportInventoryReportCsv(session, meta.name, query.data);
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
