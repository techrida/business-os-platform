import {
  AddPmWorkItemCommentBodySchema,
  addWorkItemComment,
  listWorkItemComments,
} from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; workItemId: string }> };

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, workItemId }) =>
    listWorkItemComments(session, projectId, workItemId),
  );
}

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 201, async (session, { projectId, workItemId }) =>
    addWorkItemComment(
      session,
      projectId,
      workItemId,
      await parseBody(req, AddPmWorkItemCommentBodySchema),
    ),
  );
}
