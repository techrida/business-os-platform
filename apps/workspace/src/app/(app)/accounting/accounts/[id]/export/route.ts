import { AccountLedgerExportBodySchema } from '@bos/contracts';

import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { exportAccountLedger } from '@/lib/api-gl-journals';
import { exportBody, ledgerCsv } from '../../../_lib/journals-csv';

export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('gl.journal.read'))
    return jsonResponse({ error: { message: 'Your roles do not include journal access.' } }, 403);
  const parsed = AccountLedgerExportBodySchema.safeParse(await exportBody(req));
  if (!parsed.success)
    return jsonResponse({ error: { message: 'Choose valid ledger export dates.' } }, 400);
  try {
    const { id } = await params;
    const ledger = await exportAccountLedger(session, id, parsed.data);
    return new Response(ledgerCsv(ledger), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': 'attachment; filename="account-ledger.csv"',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
