import { listWorkItemDocuments } from '@/lib/api-pm';
import { pmRoute } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; workItemId: string }> };

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, workItemId }) =>
    listWorkItemDocuments(session, projectId, workItemId),
  );
}
