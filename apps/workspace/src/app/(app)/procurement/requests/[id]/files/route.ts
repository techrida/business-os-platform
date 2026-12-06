import { randomUUID } from 'node:crypto';

import {
  CreateDocumentBodySchema,
  MAX_UPLOAD_BYTES,
  PrAttachmentKindSchema,
} from '@bos/contracts';

import { createDocument, uploadDocumentContent } from '@/lib/api-kernel';
import { linkPurchaseRequestFile } from '@/lib/api-pr-attachments';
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

/** The owner type PurchaseRequestOwnerPolicy registers (unit S01). */
const OWNER_TYPE = 'purchase_request';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bad = (message: string, status = 400): Response =>
  jsonResponse({ error: { message } }, status);

/**
 * Upload one file to a purchase request and link it, in one browser call. Same wire format as the
 * verification upload: the raw file is the request body, with the file's own Content-Type and its
 * name in `x-file-name`; the marks come in the query (`kind`, `share=1`). Three API calls follow:
 * reserve the document, stream the bytes, link it to the request. Answers 201 with the file's view.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  if (!UUID.test(id)) return bad('That is not a purchase request id.');

  const url = new URL(req.url);
  const kind = PrAttachmentKindSchema.safeParse(url.searchParams.get('kind') ?? 'other');
  if (!kind.success) return bad('That file kind is not allowed.');
  const share = url.searchParams.get('share') === '1';

  const lengthHeader = req.headers.get('content-length');
  if (lengthHeader === null || !/^\d{1,12}$/.test(lengthHeader)) {
    return bad('The upload must announce its size.', 411);
  }
  const length = Number(lengthHeader);
  if (length === 0) return bad('That file is empty.');
  // Refuse before any API call: a 25 MB+ upload costs the API a reserved row for nothing.
  if (length > MAX_UPLOAD_BYTES) return bad('That file is larger than 25 MB.', 413);
  if (req.body === null) return bad('The upload had no content.');

  const filename = decodeFileName(req.headers.get('x-file-name'));
  const contentType = baseMime(req.headers.get('content-type'));
  const parsed = CreateDocumentBodySchema.safeParse({
    ownerType: OWNER_TYPE,
    ownerId: id,
    filename,
    declaredMime: contentType,
    sizeBytes: length,
  });
  if (!parsed.success) return bad('That file name or type is not allowed.');

  try {
    const created = await createDocument(session, parsed.data);
    await uploadDocumentContent(session, created, {
      body: req.body,
      contentLength: length,
      contentType,
    });
    const view = await linkPurchaseRequestFile(
      session,
      id,
      { documentId: created.documentId, kind: kind.data, shareWithVendors: share },
      randomUUID(),
    );
    return jsonResponse(view, 201);
  } catch (err) {
    return errorResponse(err, 'upload');
  }
}
