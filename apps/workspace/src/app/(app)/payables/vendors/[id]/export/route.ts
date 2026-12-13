import { VendorStatementQuerySchema } from '@bos/contracts';

import { isGuid } from '@/components/p2/customers/format';
import { getVendorStatement } from '@/lib/api-payables-aging';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { csvDocument } from '@/lib/csv';
import { getGrants, hasGrant } from '@/lib/grants';

import { STATEMENT_KIND_LABEL } from '../../../_lib/payables-aging';

export const dynamic = 'force-dynamic';
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'ap.read'))
    return jsonResponse({ error: { message: 'Your roles do not include payables aging.' } }, 403);
  const { id } = await params;
  if (!isGuid(id)) return jsonResponse({ error: { message: 'Not found.' } }, 404);
  const q = new URL(req.url).searchParams;
  const parsed = VendorStatementQuerySchema.safeParse({ from: q.get('from'), to: q.get('to') });
  if (!parsed.success || parsed.data.from > parsed.data.to)
    return jsonResponse(
      {
        error: { message: 'Choose valid start and end dates, with the end on or after the start.' },
      },
      400,
    );
  const { from, to } = parsed.data;
  try {
    const statements = await getVendorStatement(session, id, { from, to, export: '1' });
    const rows: string[][] = [['Currency', 'Date', 'Type', 'Number', 'Debit', 'Credit', 'Balance']];
    for (const s of statements) {
      rows.push([s.currency, from, 'Opening balance', '', '', '', s.opening]);
      for (const l of s.lines)
        rows.push([
          s.currency,
          l.date,
          STATEMENT_KIND_LABEL[l.kind],
          l.number ?? '',
          l.debit,
          l.credit,
          l.balance,
        ]);
      rows.push([s.currency, to, 'Closing balance', '', '', '', s.closing]);
    }
    return new Response(csvDocument(rows), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="vendor-statement-${from}-${to}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
