import {
  CreateDocumentBodySchema,
  MAX_UPLOAD_BYTES,
  type CreateDocumentBody,
} from '@bos/contracts';

import { isGuid } from '@/components/p2/customers/format';
import {
  errorResponse,
  forbiddenOrigin,
  isSameOrigin,
  jsonResponse,
  routeSession,
} from '@/lib/bff';
import { baseMime, decodeFileName } from '@/lib/kernel-ui';
import type { Session } from '@/lib/session';

const bad = (message: string, status = 400): Response =>
  jsonResponse({ error: { message } }, status);

export interface ValidatedUpload {
  session: Session;
  id: string;
  body: ReadableStream<Uint8Array>;
  contentLength: number;
  contentType: string;
  document: CreateDocumentBody;
}

export async function ownerUploadResponse(
  req: Request,
  id: string,
  opts: {
    ownerType: string;
    invalidIdMessage: string;
  },
  upload: (validated: ValidatedUpload) => Promise<unknown>,
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!isGuid(id)) return bad(opts.invalidIdMessage);

  const lengthHeader = req.headers.get('content-length');
  if (lengthHeader === null || !/^\d{1,12}$/.test(lengthHeader)) {
    return bad('The upload must announce its size.', 411);
  }
  const length = Number(lengthHeader);
  if (length === 0) return bad('That file is empty.');
  if (length > MAX_UPLOAD_BYTES) return bad('That file is larger than 25 MB.', 413);
  if (req.body === null) return bad('The upload had no content.');

  const filename = decodeFileName(req.headers.get('x-file-name'));
  const contentType = baseMime(req.headers.get('content-type'));
  const parsed = CreateDocumentBodySchema.safeParse({
    ownerType: opts.ownerType,
    ownerId: id,
    filename,
    declaredMime: contentType,
    sizeBytes: length,
  });
  if (!parsed.success) return bad('That file name or type is not allowed.');

  try {
    const result = await upload({
      session,
      id,
      body: req.body,
      contentLength: length,
      contentType,
      document: parsed.data,
    });
    return jsonResponse(result, 201);
  } catch (err) {
    return errorResponse(err, 'upload');
  }
}
