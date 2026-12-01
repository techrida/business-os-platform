import { CreatePmWorkItemBodySchema } from '@bos/contracts';
import { WorkItemsQuerySchema, createWorkItem, listWorkItems } from '@/lib/api-pm';
import { pmRoute, parseBody, parseQuery } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string }> };

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId }) =>
    listWorkItems(session, projectId, parseQuery(req, WorkItemsQuerySchema)),
  );
}

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 201, async (session, { projectId }) =>
    createWorkItem(session, projectId, await parseBody(req, CreatePmWorkItemBodySchema)),
  );
}
