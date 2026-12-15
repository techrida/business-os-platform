import { CreateDocumentBodySchema, SIGNATURE_IMAGE_MAX_BYTES } from '@bos/contracts';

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
  const signerId = new URL(req.url).searchParams.get('signerId') ?? '';
  if (!UUID.test(id)) return bad('That is not a contract id.');
  if (!UUID.test(signerId)) return bad('That is not a signer id.');
  const lengthHeader = req.headers.get('content-length');
  if (lengthHeader === null || !/^\d{1,12}$/.test(lengthHeader))
    return bad('The drawing must announce its size.', 411);
  const length = Number(lengthHeader);
  if (length === 0) return bad('The drawing is empty.');
  if (length > SIGNATURE_IMAGE_MAX_BYTES) return bad('That drawing is too large.', 413);
  if (req.body === null) return bad('The drawing had no content.');
  const contentType = baseMime(req.headers.get('content-type'));
  if (contentType !== 'image/png') return bad('Send the drawing as a PNG image.');
  const parsed = CreateDocumentBodySchema.safeParse({
    ownerType: 'contract_signer',
    ownerId: signerId,
    filename: decodeFileName(req.headers.get('x-file-name')) || 'signature.png',
    declaredMime: 'image/png',
    sizeBytes: length,
  });
  if (!parsed.success) return bad('Send the drawing as a PNG image.');
  try {
    const created = await createDocument(session, parsed.data);
    await uploadDocumentContent(session, created, {
      body: req.body,
      contentLength: length,
      contentType: 'image/png',
    });
    return jsonResponse({ documentId: created.documentId }, 201);
  } catch (error) {
    return errorResponse(error, 'upload');
  }
}
