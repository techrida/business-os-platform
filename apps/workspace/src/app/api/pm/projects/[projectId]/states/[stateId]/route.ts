import { UpdatePmStateBodySchema } from '@bos/contracts';
import { deletePmState, updatePmState } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; stateId: string }> };

export function PATCH(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, stateId }) =>
    updatePmState(session, projectId, stateId, await parseBody(req, UpdatePmStateBodySchema)),
  );
}

export function DELETE(req: Request, { params }: Params) {
  return pmRoute(req, params, 204, async (session, { projectId, stateId }) =>
    deletePmState(session, projectId, stateId),
  );
}
