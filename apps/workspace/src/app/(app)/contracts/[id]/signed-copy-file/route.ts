import { CreateDocumentBodySchema, MAX_UPLOAD_BYTES } from '@bos/contracts';

import { createDocument, uploadDocumentContent } from '@/lib/api-kernel';
import {
  errorResponse,
  forbiddenOrigin,
  isSameOrigin,
  jsonResponse,
  routeSession,
} from '@/lib/bff';
import { baseMime, decodeFileName } from '@/lib/kernel-ui';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (message: string, status = 400): Response =>
  jsonResponse({ error: { message } }, status);

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  const versionId = new URL(req.url).searchParams.get('versionId') ?? '';
  if (!UUID.test(id)) return bad('That is not a contract id.');
  if (!UUID.test(versionId)) return bad('That is not a contract version id.');
  const lengthHeader = req.headers.get('content-length');
  if (lengthHeader === null || !/^\d{1,12}$/.test(lengthHeader))
    return bad('The file must announce its size.', 411);
  const length = Number(lengthHeader);
  if (length === 0) return bad('That file is empty.');
  if (length > MAX_UPLOAD_BYTES) return bad('That file is larger than 25 MB.', 413);
  if (req.body === null) return bad('The file had no content.');
  const contentType = baseMime(req.headers.get('content-type'));
  const parsed = CreateDocumentBodySchema.safeParse({
    ownerType: 'contract_version',
    ownerId: versionId,
    filename: decodeFileName(req.headers.get('x-file-name')),
    declaredMime: contentType,
    sizeBytes: length,
  });
  if (!parsed.success) return bad('That file name or type is not allowed.');
  try {
    const created = await createDocument(session, parsed.data);
    const uploaded = await uploadDocumentContent(session, created, {
      body: req.body,
      contentLength: length,
      contentType,
    });
    return jsonResponse(
      { documentId: created.documentId, versionId: created.versionId, status: uploaded.status },
      201,
    );
  } catch (error) {
    return errorResponse(error, 'upload');
  }
}
