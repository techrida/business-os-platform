import { UpdatePmSavedViewBodySchema, deletePmView, getPmView, updatePmView } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; viewId: string }> };

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, viewId }) =>
    getPmView(session, projectId, viewId),
  );
}

export function PATCH(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, viewId }) =>
    updatePmView(session, projectId, viewId, await parseBody(req, UpdatePmSavedViewBodySchema)),
  );
}

export function DELETE(req: Request, { params }: Params) {
  return pmRoute(req, params, 204, async (session, { projectId, viewId }) =>
    deletePmView(session, projectId, viewId),
  );
}
