import { isGuid } from '@/components/p2/customers/format';
import { getVendorStatement } from '@/lib/api-payables-aging';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { csvDocument } from '@/lib/csv';
import { getGrants, hasGrant } from '@/lib/grants';

import { STATEMENT_KIND_LABEL } from '../../../_lib/payables-aging';

export const dynamic = 'force-dynamic';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HEADER = ['Currency', 'Date', 'Type', 'Number', 'Debit', 'Credit', 'Balance'];

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  // Live grants (GET /v1/me), as the statement page is gated on.
  if (!hasGrant(await getGrants(session), 'ap.read'))
    return jsonResponse({ error: { message: 'Your roles do not include payables aging.' } }, 403);
  const { id } = await context.params;
  if (!isGuid(id)) return jsonResponse({ error: { message: 'Not found.' } }, 404);
  const params = new URL(req.url).searchParams;
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  if (!DATE.test(from) || !DATE.test(to) || from > to)
    return jsonResponse(
      {
        error: { message: 'Choose valid start and end dates, with the end on or after the start.' },
      },
      400,
    );
  try {
    const statements = await getVendorStatement(session, id, { from, to, export: '1' });
    const rows = [
      HEADER,
      ...statements.flatMap((statement) => [
        [statement.currency, statement.from, 'Opening balance', '', '', '', statement.opening],
        ...statement.lines.map((line) => [
          statement.currency,
          line.date,
          STATEMENT_KIND_LABEL[line.kind],
          line.number ?? '',
          line.debit,
          line.credit,
          line.balance,
        ]),
        [statement.currency, statement.to, 'Closing balance', '', '', '', statement.closing],
      ]),
    ];
    return new Response(csvDocument(rows), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="vendor-statement-${from}-${to}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
