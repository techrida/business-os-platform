import { UpdateMilestoneBodySchema } from '@bos/contracts';
import { getMilestone, updateMilestone } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; milestoneId: string }> };

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, milestoneId }) =>
    getMilestone(session, projectId, milestoneId),
  );
}

export function PATCH(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, milestoneId }) =>
    updateMilestone(
      session,
      projectId,
      milestoneId,
      await parseBody(req, UpdateMilestoneBodySchema),
    ),
  );
}
