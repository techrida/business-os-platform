import { BalanceSheetExportBodySchema } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import { exportBalanceSheet } from '@/lib/api-gl-reports';
import { errorResponse, jsonResponse } from '@/lib/bff';
import { csvDocument, csvResponse } from '@/lib/csv';

import { requireStatementSession } from '../../_lib/statement-export';
import { statementCsv } from '../../_lib/statement-links';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const session = await requireStatementSession();
  if (session instanceof Response) return session;

  const params = new URL(req.url).searchParams;
  const asOf = params.get('asOf') || kathmanduDateString(new Date());
  const compareAsOf = params.get('compareAsOf') || undefined;
  const parsed = BalanceSheetExportBodySchema.safeParse({
    asOf,
    ...(compareAsOf ? { compareAsOf } : {}),
  });
  if (!parsed.success)
    return jsonResponse({ error: { message: 'Choose a valid balance sheet date.' } }, 400);

  try {
    const dto = await exportBalanceSheet(session, parsed.data);
    return csvResponse(
      csvDocument(statementCsv(dto, 'Balance sheet')),
      `balance-sheet-${parsed.data.asOf}.csv`,
    );
  } catch (error) {
    return errorResponse(error);
  }
}
