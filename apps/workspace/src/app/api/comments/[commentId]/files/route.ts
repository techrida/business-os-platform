import {
  COMMENT_DOCUMENT_OWNER_TYPE,
  CreateDocumentBodySchema,
  MAX_UPLOAD_BYTES,
} from '@bos/contracts';

import { projectVersion } from '@/components/p2/crm/verification-file';
import { ApiError } from '@/lib/api';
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

/**
 * Upload one file to a comment. Same wire format as the verification upload: the raw file is the
 * request body, with its name in `x-file-name`. The documents service checks that the caller is
 * the comment's author, the comment is live and at most five files are attached. Answers 201.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ commentId: string }> },
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { commentId } = await params;
  if (!UUID.test(commentId)) return bad('That is not a comment id.');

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
    ownerType: COMMENT_DOCUMENT_OWNER_TYPE,
    ownerId: commentId,
    filename,
    declaredMime: contentType,
    sizeBytes: length,
  });
  if (!parsed.success) return bad('That file name or type is not allowed.');

  try {
    const created = await createDocument(session, parsed.data);
    const version = await uploadDocumentContent(session, created, {
      body: req.body,
      contentLength: length,
      contentType,
    });
    return jsonResponse(projectVersion(version), 201);
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      return jsonResponse(
        {
          error: {
            message: 'You can attach files only to your own comment, at most five.',
            reload: true,
          },
        },
        409,
      );
    }
    return errorResponse(err, 'upload');
  }
}
