import { revokeSharedDocument } from '@/lib/api-pm';
import { pmRoute } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; documentId: string }> };

export function DELETE(req: Request, { params }: Params) {
  return pmRoute(req, params, 204, async (session, { projectId, documentId }) =>
    revokeSharedDocument(session, projectId, documentId),
  );
}
