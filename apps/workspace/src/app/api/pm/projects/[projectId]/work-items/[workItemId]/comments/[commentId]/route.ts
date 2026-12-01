import { deleteWorkItemComment } from '@/lib/api-pm';
import { pmRoute } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; workItemId: string; commentId: string }> };

export function DELETE(req: Request, { params }: Params) {
  return pmRoute(req, params, 204, async (session, { projectId, workItemId, commentId }) =>
    deleteWorkItemComment(session, projectId, workItemId, commentId),
  );
}
