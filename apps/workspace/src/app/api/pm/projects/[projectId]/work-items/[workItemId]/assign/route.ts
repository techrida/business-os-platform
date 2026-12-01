import { AssignPmWorkItemBodySchema } from '@bos/contracts';
import { assignWorkItem } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; workItemId: string }> };

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, workItemId }) =>
    assignWorkItem(
      session,
      projectId,
      workItemId,
      await parseBody(req, AssignPmWorkItemBodySchema),
    ),
  );
}
