import { GlStatementExportBodySchema } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { exportProfitAndLoss } from '@/lib/api-gl-reports';

import { statementCsv, resolvePeriod } from '../../_lib/statement-links';
import { csvDocument } from '@/lib/csv';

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
  const rawProjectId = params.get('projectId') || undefined;
  const parsed = GlStatementExportBodySchema.safeParse({
    from: period.from,
    to: period.to,
    ...(comparison ? { compareFrom: comparison.from, compareTo: comparison.to } : {}),
    ...(rawProjectId ? { projectId: rawProjectId } : {}),
  });
  if (!parsed.success)
    return jsonResponse({ error: { message: 'Choose a valid statement period.' } }, 400);

  try {
    const dto = await exportProfitAndLoss(session, parsed.data);
    return new Response(csvDocument(statementCsv(dto, 'Profit and loss')), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="profit-and-loss-${parsed.data.from}-${parsed.data.to}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
