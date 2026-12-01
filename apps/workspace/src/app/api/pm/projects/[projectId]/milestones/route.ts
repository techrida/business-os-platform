import { CreateMilestoneBodySchema } from '@bos/contracts';
import { createMilestone, listMilestones } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string }> };

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId }) =>
    listMilestones(session, projectId),
  );
}

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 201, async (session, { projectId }) =>
    createMilestone(session, projectId, await parseBody(req, CreateMilestoneBodySchema)),
  );
}
