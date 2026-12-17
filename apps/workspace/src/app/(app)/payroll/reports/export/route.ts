import { PayrollReportKeySchema, PayrollReportQuerySchema } from '@bos/contracts';

import { getPayrollReport } from '@/lib/api-payroll-outputs';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { payrollReportCsv } from '../_lib/report-csv';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'payroll.report.read')) {
    return jsonResponse({ error: { message: 'Your roles do not include payroll reports.' } }, 403);
  }
  const params = new URL(req.url).searchParams;
  const key = PayrollReportKeySchema.safeParse(params.get('key'));
  const runId = params.get('runId');
  const fiscalPeriodId = params.get('fiscalPeriodId');
  const query = PayrollReportQuerySchema.safeParse({
    ...(runId !== null ? { runId } : {}),
    ...(fiscalPeriodId !== null ? { fiscalPeriodId } : {}),
  });
  if (!key.success || !query.success) {
    return jsonResponse({ error: { message: 'Choose a report and a run.' } }, 400);
  }
  try {
    const report = await getPayrollReport(session, key.data, {
      ...(query.data.runId !== undefined ? { runId: query.data.runId } : {}),
      ...(query.data.fiscalPeriodId !== undefined
        ? { fiscalPeriodId: query.data.fiscalPeriodId }
        : {}),
      export: '1',
    });
    const id = query.data.runId ?? query.data.fiscalPeriodId ?? '';
    return new Response(payrollReportCsv(report), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="${key.data}-${id}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
