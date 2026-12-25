import { PmRelationBodySchema } from '@bos/contracts';
import { listWorkItemRelations, removeWorkItemRelation, setWorkItemRelation } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; workItemId: string }> };

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, workItemId }) =>
    listWorkItemRelations(session, projectId, workItemId),
  );
}

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, workItemId }) =>
    setWorkItemRelation(session, projectId, workItemId, await parseBody(req, PmRelationBodySchema)),
  );
}

export function DELETE(req: Request, { params }: Params) {
  return pmRoute(req, params, 204, async (session, { projectId, workItemId }) =>
    removeWorkItemRelation(
      session,
      projectId,
      workItemId,
      await parseBody(req, PmRelationBodySchema),
    ),
  );
}
