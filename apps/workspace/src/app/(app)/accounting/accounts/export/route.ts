import { listGlAccounts } from '@/lib/api-gl';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { csvDocument } from '@/lib/csv';
import { getGrants, hasGrant } from '@/lib/grants';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'gl.account.read'))
    return jsonResponse(
      { error: { message: 'Your roles do not include the chart of accounts.' } },
      403,
    );
  try {
    const accounts = await listGlAccounts(session, { export: '1' });
    const codes = new Map(accounts.map((account) => [account.id, account.code]));
    const yesNo = (value: boolean) => (value ? 'Yes' : 'No');
    const rows = [
      [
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
      ],
      ...accounts.map((a) => [
        a.code,
        a.name,
        a.type,
        a.parentId ? (codes.get(a.parentId) ?? '') : '',
        yesNo(a.isPostable),
        yesNo(a.isControl),
        a.currency ?? 'NPR',
        a.status,
        yesNo(a.isExample),
        a.balanceNpr,
      ]),
    ];
    return new Response(csvDocument(rows), {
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
