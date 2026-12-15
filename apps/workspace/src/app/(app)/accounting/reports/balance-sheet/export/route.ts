import { BalanceSheetQuerySchema } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import { csvDocument } from '@/lib/csv';
import { getBalanceSheet } from '@/lib/api-gl-reports';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { statementCsv } from '../../_lib/statement-links';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('gl.report.read'))
    return jsonResponse({ error: { message: 'Your roles do not include the statements.' } }, 403);

  const params = new URL(req.url).searchParams;
  const asOf = params.get('asOf') || kathmanduDateString(new Date());
  const compareAsOf = params.get('compareAsOf') || undefined;
  const parsed = BalanceSheetQuerySchema.safeParse({
    asOf,
    ...(compareAsOf ? { compareAsOf } : {}),
    export: '1',
  });
  if (!parsed.success)
    return jsonResponse({ error: { message: 'Choose a valid balance sheet date.' } }, 400);

  try {
    const dto = await getBalanceSheet(session, parsed.data);
    return new Response(csvDocument(statementCsv(dto, 'Balance sheet')), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="balance-sheet-${parsed.data.asOf}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
