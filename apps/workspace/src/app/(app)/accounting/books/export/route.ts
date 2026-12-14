import { getPostingRun } from '@/lib/api-gl-books';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { csvDocument } from '@/lib/csv';
import { getPermissionCheck } from '@/lib/live-permissions';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('gl.books.manage'))
    return jsonResponse({ error: { message: 'Your roles do not include the books.' } }, 403);
  const run = new URL(req.url).searchParams.get('run') ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(run))
    return jsonResponse({ error: { message: 'Choose a valid books run.' } }, 400);
  try {
    const detail = await getPostingRun(session, run, { export: '1' });
    const rows = [
      ['Check', 'Label', 'Ledger', 'Records', 'Difference', 'Explained by'],
      ...detail.report.tieOuts.map((row) => [
        row.key,
        row.label,
        row.left,
        row.right,
        row.difference,
        row.explainedBy,
      ]),
    ];
    return new Response(csvDocument(rows), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="books-run-${detail.generation}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
