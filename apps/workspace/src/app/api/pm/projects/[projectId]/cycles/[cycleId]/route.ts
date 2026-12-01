import { UpdatePmCycleBodySchema, deletePmCycle, updatePmCycle } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; cycleId: string }> };

export function PATCH(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, cycleId }) =>
    updatePmCycle(session, projectId, cycleId, await parseBody(req, UpdatePmCycleBodySchema)),
  );
}

export function DELETE(req: Request, { params }: Params) {
  return pmRoute(req, params, 204, async (session, { projectId, cycleId }) =>
    deletePmCycle(session, projectId, cycleId),
  );
}
