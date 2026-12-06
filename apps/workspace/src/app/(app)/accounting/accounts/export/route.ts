import { listGlAccounts } from '@/lib/api-gl';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { csvDocument } from '@/lib/csv';
import { getGrants, hasGrant } from '@/lib/grants';

export const dynamic = 'force-dynamic';

const HEADER = [
  'Code',
  'Name',
  'Type',
  'Parent code',
  'Postable',
  'Control',
  'Currency',
  'Status',
  'Example',
  'Balance (NPR)',
];

const TYPE = {
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expense',
};
const yesNo = (value: boolean) => (value ? 'Yes' : 'No');

/** The chart of accounts as a CSV download. The API records the read as an export (`export=1`). */
export async function GET(): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  // Live grants (GET /v1/me), as the page is gated on, not the role defaults.
  if (!hasGrant(await getGrants(session), 'gl.account.read'))
    return jsonResponse(
      { error: { message: 'Your roles do not include the chart of accounts.' } },
      403,
    );
  try {
    const accounts = await listGlAccounts(session, { export: '1' });
    const codeOf = new Map(accounts.map((a) => [a.id, a.code]));
    const rows = accounts.map((a) => [
      a.code,
      a.name,
      TYPE[a.type],
      a.parentId === null ? '' : (codeOf.get(a.parentId) ?? ''),
      yesNo(a.isPostable),
      yesNo(a.isControl),
      a.currency ?? 'NPR',
      a.status === 'retired' ? 'Retired' : 'Active',
      yesNo(a.isExample),
      a.balanceNpr,
    ]);
    return new Response(csvDocument([HEADER, ...rows]), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': 'attachment; filename="chart-of-accounts.csv"',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
