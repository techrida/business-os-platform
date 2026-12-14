import { JournalExportBodySchema } from '@bos/contracts';

import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { exportJournals } from '@/lib/api-gl-journals';
import { exportBody, journalsCsv } from '../../_lib/journals-csv';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('gl.journal.read'))
    return jsonResponse({ error: { message: 'Your roles do not include journal access.' } }, 403);
  const parsed = JournalExportBodySchema.safeParse(await exportBody(req));
  if (!parsed.success)
    return jsonResponse({ error: { message: 'Choose valid journal export filters.' } }, 400);
  try {
    const rows = await exportJournals(session, parsed.data);
    return new Response(journalsCsv(rows), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': 'attachment; filename="journals.csv"',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
