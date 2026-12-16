import { ProjectProfitabilityExportBodySchema } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { z } from 'zod';

import { csvDocument } from '@/lib/csv';
import { exportProjectProfitability } from '@/lib/api-gl-reports';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { listFiscalYears } from '@/lib/api-gl-periods';

import { resolvePeriod } from '../../_lib/statement-links';

export const dynamic = 'force-dynamic';

const GUID = z.guid();

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('gl.report.read'))
    return jsonResponse({ error: { message: 'Your roles do not include the statements.' } }, 403);

  const params = new URL(req.url).searchParams;
  const years = await listFiscalYears(session);
  const today = kathmanduDateString(new Date());
  const period = resolvePeriod(params.get('period') ?? undefined, years, today);
  const rawProjectId = params.get('projectId') || undefined;
  const projectId = rawProjectId && GUID.safeParse(rawProjectId).success ? rawProjectId : undefined;
  const parsed = ProjectProfitabilityExportBodySchema.safeParse({
    from: period.from,
    to: period.to,
    ...(projectId ? { projectId } : {}),
  });
  if (!parsed.success)
    return jsonResponse({ error: { message: 'Choose a valid project report period.' } }, 400);

  try {
    const dto = await exportProjectProfitability(session, parsed.data);
    const hasMemo = dto.timesheetCostVisible;
    const rows: string[][] = [
      ['Report', 'Project profitability'],
      ['Period', dto.from, dto.to],
    ];
    if (dto.booksState !== 'live')
      rows.push(['Status', 'The books are in trial. Figures can still change.']);
    if (!dto.reviewed) rows.push(['Status', 'Not reviewed by an accountant']);
    rows.push([
      'Project',
      'Revenue (NPR)',
      'Direct cost (NPR)',
      'Margin (NPR)',
      'Margin %',
      ...(hasMemo ? ['Timesheet cost (memo)'] : []),
    ]);
    for (const row of dto.rows) {
      const memo =
        row.timesheetCost?.map((cost) => `${cost.currency} ${cost.amount}`).join('; ') ?? '';
      rows.push([
        row.projectName,
        row.revenueNpr,
        row.directCostNpr,
        row.marginNpr,
        row.marginPct ?? '-',
        ...(hasMemo ? [memo || '-'] : []),
      ]);
    }
    rows.push([
      'Total',
      dto.totalRevenueNpr,
      dto.totalDirectCostNpr,
      dto.totalMarginNpr,
      '',
      ...(hasMemo ? [''] : []),
    ]);

    return new Response(csvDocument(rows), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="project-profitability-${parsed.data.from}-${parsed.data.to}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
