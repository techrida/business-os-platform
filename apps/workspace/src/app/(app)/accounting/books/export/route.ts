import { isGuid } from '@/components/p2/customers/format';
import { exportPostingRun } from '@/lib/api-gl-books';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { csvDocument, csvResponse } from '@/lib/csv';
import { getPermissionCheck } from '@/lib/live-permissions';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('gl.books.manage'))
    return jsonResponse({ error: { message: 'Your roles do not include the books.' } }, 403);
  const run = new URL(req.url).searchParams.get('run') ?? '';
  if (!isGuid(run)) return jsonResponse({ error: { message: 'Choose a valid books run.' } }, 400);
  try {
    const detail = await exportPostingRun(session, run);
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
    return csvResponse(csvDocument(rows), `books-run-${detail.generation}.csv`);
  } catch (err) {
    return errorResponse(err);
  }
}
