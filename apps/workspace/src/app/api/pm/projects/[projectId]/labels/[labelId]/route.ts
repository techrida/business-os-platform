import { UpdatePmLabelBodySchema, deletePmLabel, updatePmLabel } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; labelId: string }> };

export function PATCH(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, labelId }) =>
    updatePmLabel(session, projectId, labelId, await parseBody(req, UpdatePmLabelBodySchema)),
  );
}

export function DELETE(req: Request, { params }: Params) {
  return pmRoute(req, params, 204, async (session, { projectId, labelId }) =>
    deletePmLabel(session, projectId, labelId),
  );
}
