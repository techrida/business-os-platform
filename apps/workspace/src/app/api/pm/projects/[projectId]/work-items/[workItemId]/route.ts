import { UpdatePmWorkItemBodySchema } from '@bos/contracts';
import { getWorkItem, updateWorkItem } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; workItemId: string }> };

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, workItemId }) =>
    getWorkItem(session, projectId, workItemId),
  );
}

export function PATCH(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, workItemId }) =>
    updateWorkItem(
      session,
      projectId,
      workItemId,
      await parseBody(req, UpdatePmWorkItemBodySchema),
    ),
  );
}
