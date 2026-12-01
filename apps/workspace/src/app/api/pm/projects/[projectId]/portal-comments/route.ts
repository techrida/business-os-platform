import { CreatePortalProjectCommentBodySchema } from '@bos/contracts';
import { createPortalComment, listPortalComments } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string }> };

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId }) =>
    listPortalComments(session, projectId),
  );
}

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 201, async (session, { projectId }) =>
    createPortalComment(
      session,
      projectId,
      await parseBody(req, CreatePortalProjectCommentBodySchema),
    ),
  );
}
