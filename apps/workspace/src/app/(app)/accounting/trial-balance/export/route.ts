import { TrialBalanceExportBodySchema } from '@bos/contracts';

import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { exportTrialBalance } from '@/lib/api-gl-journals';
import { exportBody, trialBalanceCsv } from '../../_lib/journals-csv';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('gl.report.read'))
    return jsonResponse(
      { error: { message: 'Your roles do not include trial balance access.' } },
      403,
    );
  const parsed = TrialBalanceExportBodySchema.safeParse(await exportBody(req));
  if (!parsed.success)
    return jsonResponse({ error: { message: 'Choose a valid trial balance period.' } }, 400);
  try {
    const report = await exportTrialBalance(session, parsed.data);
    return new Response(trialBalanceCsv(report), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': 'attachment; filename="trial-balance.csv"',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
