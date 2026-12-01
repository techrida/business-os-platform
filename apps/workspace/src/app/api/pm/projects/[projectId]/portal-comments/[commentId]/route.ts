import { deletePortalComment } from '@/lib/api-pm';
import { pmRoute } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; commentId: string }> };

export function DELETE(req: Request, { params }: Params) {
  return pmRoute(req, params, 204, async (session, { projectId, commentId }) =>
    deletePortalComment(session, projectId, commentId),
  );
}
