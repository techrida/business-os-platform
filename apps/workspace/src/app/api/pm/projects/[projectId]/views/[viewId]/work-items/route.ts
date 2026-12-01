import { ViewWorkItemsQuerySchema, listPmViewWorkItems } from '@/lib/api-pm';
import { pmRoute, parseQuery } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; viewId: string }> };

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, viewId }) =>
    listPmViewWorkItems(session, projectId, viewId, parseQuery(req, ViewWorkItemsQuerySchema)),
  );
}
