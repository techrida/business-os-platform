import { JournalExportBodySchema } from '@bos/contracts';

import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { csvResponse } from '@/lib/csv';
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
    return csvResponse(journalsCsv(rows), 'journals.csv');
  } catch (error) {
    return errorResponse(error);
  }
}
