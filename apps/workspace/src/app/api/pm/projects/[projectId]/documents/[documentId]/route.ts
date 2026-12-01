import { getPmDocument, getWorkItem, latestPmFile } from '@/lib/api-pm';
import { removeDocument } from '@/lib/api-kernel';
import { RouteRejection, pmRoute } from '@/app/api/pm/_shared';
import type { Session } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; documentId: string }> };

async function ownedDocument(session: Session, projectId: string, documentId: string) {
  const doc = await getPmDocument(session, documentId);
  if (doc.id !== documentId.toLowerCase()) throw new RouteRejection('File not found.', 404);
  if (doc.ownerType === 'pm_work_item') await getWorkItem(session, projectId, doc.ownerId);
  else if (doc.ownerType !== 'project_shared_document' || doc.ownerId !== projectId.toLowerCase()) {
    throw new RouteRejection('File not found.', 404);
  }
  return doc;
}

export function GET(req: Request, { params }: Params) {
  return pmRoute(
    req,
    params,
    200,
    async (session, { projectId, documentId }) => {
      const file = latestPmFile(await ownedDocument(session, projectId, documentId));
      if (!file) throw new RouteRejection('File not found.', 404);
      return file;
    },
    { slide: false },
  );
}

export function DELETE(req: Request, { params }: Params) {
  return pmRoute(req, params, 204, async (session, { projectId, documentId }) => {
    await ownedDocument(session, projectId, documentId);
    await removeDocument(session, documentId);
  });
}
