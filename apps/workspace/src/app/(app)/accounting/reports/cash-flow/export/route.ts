import { CashFlowExportBodySchema } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import { csvDocument } from '@/lib/csv';
import { exportCashFlow } from '@/lib/api-gl-reports';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { listFiscalYears } from '@/lib/api-gl-periods';

import { resolvePeriod, statementCsv } from '../../_lib/statement-links';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('gl.report.read'))
    return jsonResponse({ error: { message: 'Your roles do not include the statements.' } }, 403);

  const params = new URL(req.url).searchParams;
  const years = await listFiscalYears(session);
  const today = kathmanduDateString(new Date());
  const period = resolvePeriod(params.get('period') ?? undefined, years, today);
  const compareValue = params.get('compare');
  const comparison = compareValue ? resolvePeriod(compareValue, years, today) : null;
  const parsed = CashFlowExportBodySchema.safeParse({
    from: period.from,
    to: period.to,
    ...(comparison ? { compareFrom: comparison.from, compareTo: comparison.to } : {}),
  });
  if (!parsed.success)
    return jsonResponse({ error: { message: 'Choose a valid cash flow period.' } }, 400);

  try {
    const dto = await exportCashFlow(session, parsed.data);
    return new Response(csvDocument(statementCsv(dto, 'Cash flow')), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="cash-flow-${parsed.data.from}-${parsed.data.to}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
