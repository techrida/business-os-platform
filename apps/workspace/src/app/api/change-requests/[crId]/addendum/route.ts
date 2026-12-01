import { CreateDocumentBodySchema, MAX_UPLOAD_BYTES } from '@bos/contracts';
import { isUuid, pmRoute, RouteRejection } from '@/app/api/pm/_shared';
import { getChangeRequest } from '@/lib/api-cr-uat';
import { createDocument, uploadDocumentContent } from '@/lib/api-kernel';
import { getPmDocument, pmFileView } from '@/lib/api-pm';
import { getProject } from '@/lib/api-projects';
import { baseMime, decodeFileName } from '@/lib/kernel-ui';
import { getGrants, grantScope } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Params = { params: Promise<{ crId: string }> };

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 201, async (session, { crId }) => {
    const cr = await getChangeRequest(session, crId);
    const [project, grants, me] = await Promise.all([
      getProject(session, cr.projectId),
      getGrants(session),
      getMeOrNull(session.accessToken),
    ]);
    const scope = grantScope(grants, 'change_request.submit');
    if (!(
      scope === 'all' ||
      ((scope === 'department' || scope === 'own') && me?.id === project.projectManagerUserId)
    )) {
      throw new RouteRejection('You do not have permission to upload the signed addendum.', 403);
    }
    if (
      cr.status !== 'assessing' ||
      project.status === 'completed' ||
      project.status === 'cancelled'
    )
      throw new RouteRejection('This request can no longer be submitted. Reload the page.', 409);
    const length = req.headers.get('content-length');
    if (length === null || !/^\d{1,12}$/.test(length))
      throw new RouteRejection('The upload must announce its size.', 411);
    if (Number(length) > MAX_UPLOAD_BYTES)
      throw new RouteRejection('That file is larger than 25 MB.', 413);
    if (!req.body || Number(length) === 0) throw new RouteRejection('That file is empty.');
    const parsed = CreateDocumentBodySchema.safeParse({
      ownerType: 'change_request',
      ownerId: crId,
      filename: decodeFileName(req.headers.get('x-file-name')),
      declaredMime: baseMime(req.headers.get('content-type')),
      sizeBytes: Number(length),
    });
    if (!parsed.success) throw new RouteRejection('That file name or type is not allowed.');
    const created = await createDocument(session, parsed.data);
    const version = await uploadDocumentContent(session, created, {
      body: req.body,
      contentLength: parsed.data.sizeBytes,
      contentType: parsed.data.declaredMime,
    });
    return pmFileView(version);
  });
}

export function GET(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { crId }) => {
    const query = new URL(req.url).searchParams;
    const documentId = query.get('documentId') ?? '';
    const versionId = query.get('versionId') ?? '';
    if (!isUuid(documentId) || !isUuid(versionId)) throw new RouteRejection('Invalid document.');
    const doc = await getPmDocument(session, documentId);
    if (doc.ownerType !== 'change_request' || doc.ownerId !== crId.toLowerCase())
      throw new RouteRejection('Document not found.', 404);
    const version = doc.versions.find((v) => v.id === versionId.toLowerCase());
    if (!version) throw new RouteRejection('Document version not found.', 404);
    return pmFileView(version);
  });
}
