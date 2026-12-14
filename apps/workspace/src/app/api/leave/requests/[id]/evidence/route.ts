import { CreateDocumentBodySchema, MAX_UPLOAD_BYTES } from '@bos/contracts';
import { isUuid, pmRoute, RouteRejection } from '@/app/api/pm/_shared';
import { getLeaveRequest } from '@/lib/api-leave';
import { createDocument, uploadDocumentContent } from '@/lib/api-kernel';
import { getPmDocument, pmFileView } from '@/lib/api-pm';
import { baseMime, decodeFileName } from '@/lib/kernel-ui';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Params = { params: Promise<{ id: string }> };
const MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 201, async (session, { id }) => {
    const request = await getLeaveRequest(session, id);
    if (request.status !== 'draft' && request.status !== 'returned')
      throw new RouteRejection(
        'This leave request can no longer be changed. Reload the page.',
        409,
      );
    if (!request.evidenceUploadAllowed)
      throw new RouteRejection('Show the paper to HR. No file is stored.', 409);
    const length = req.headers.get('content-length');
    if (length === null || !/^\d{1,12}$/.test(length))
      throw new RouteRejection('The upload must announce its size.', 411);
    if (Number(length) > MAX_UPLOAD_BYTES)
      throw new RouteRejection('That file is larger than 25 MB.', 413);
    if (!req.body || Number(length) === 0) throw new RouteRejection('That file is empty.');
    const parsed = CreateDocumentBodySchema.safeParse({
      ownerType: 'leave_request',
      ownerId: id,
      filename: decodeFileName(req.headers.get('x-file-name')),
      declaredMime: baseMime(req.headers.get('content-type')),
      sizeBytes: Number(length),
    });
    if (!parsed.success) throw new RouteRejection('That file name or type is not allowed.');
    if (!MIME.includes(parsed.data.declaredMime as (typeof MIME)[number]))
      throw new RouteRejection('Choose a photo or a PDF.', 415);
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
  return pmRoute(req, params, 200, async (session, { id }) => {
    const query = new URL(req.url).searchParams;
    const documentId = query.get('documentId') ?? '';
    const versionId = query.get('versionId');
    if (!isUuid(documentId) || (versionId !== null && !isUuid(versionId)))
      throw new RouteRejection('Invalid document.');
    const doc = await getPmDocument(session, documentId);
    if (doc.ownerType !== 'leave_request' || doc.ownerId !== id.toLowerCase())
      throw new RouteRejection('Document not found.', 404);
    const version =
      versionId === null
        ? doc.versions[0]
        : doc.versions.find((v) => v.id === versionId.toLowerCase());
    if (!version) throw new RouteRejection('Document version not found.', 404);
    return pmFileView(version);
  });
}
