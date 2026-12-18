import { CreateDocumentBodySchema } from '@bos/contracts';

import { UUID } from '@/components/p2/crm/action-helpers';
import { createDocument, uploadDocumentContent } from '@/lib/api-kernel';
import {
  errorResponse,
  forbiddenOrigin,
  isSameOrigin,
  jsonResponse,
  routeSession,
} from '@/lib/bff';
import { baseMime, decodeFileName } from '@/lib/kernel-ui';

const bad = (message: string, status = 400): Response =>
  jsonResponse({ error: { message } }, status);

export interface ContractUploadOptions {
  ownerType: 'contract_signer' | 'contract_version';
  ownerParam: string;
  invalidOwnerMessage: string;
  missingLengthMessage: string;
  emptyMessage: string;
  maxBytes: number;
  tooLargeMessage: string;
  noContentMessage: string;
  requiredMime?: string;
  invalidMimeMessage: string;
  defaultFilename?: string;
  responseBody: (
    created: Awaited<ReturnType<typeof createDocument>>,
    uploaded: Awaited<ReturnType<typeof uploadDocumentContent>>,
  ) => Record<string, unknown>;
}

export async function contractUploadResponse(
  req: Request,
  params: Promise<{ id: string }>,
  opts: ContractUploadOptions,
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  const ownerId = new URL(req.url).searchParams.get(opts.ownerParam) ?? '';
  if (!UUID.test(id)) return bad('That is not a contract id.');
  if (!UUID.test(ownerId)) return bad(opts.invalidOwnerMessage);
  const lengthHeader = req.headers.get('content-length');
  if (lengthHeader === null || !/^\d{1,12}$/.test(lengthHeader))
    return bad(opts.missingLengthMessage, 411);
  const length = Number(lengthHeader);
  if (length === 0) return bad(opts.emptyMessage);
  if (length > opts.maxBytes) return bad(opts.tooLargeMessage, 413);
  if (req.body === null) return bad(opts.noContentMessage);
  const contentType = baseMime(req.headers.get('content-type'));
  if (opts.requiredMime !== undefined && contentType !== opts.requiredMime)
    return bad(opts.invalidMimeMessage);
  const decoded = decodeFileName(req.headers.get('x-file-name'));
  const parsed = CreateDocumentBodySchema.safeParse({
    ownerType: opts.ownerType,
    ownerId,
    filename: opts.defaultFilename !== undefined ? decoded || opts.defaultFilename : decoded,
    declaredMime: opts.requiredMime ?? contentType,
    sizeBytes: length,
  });
  if (!parsed.success) return bad(opts.invalidMimeMessage);
  try {
    const created = await createDocument(session, parsed.data);
    const uploaded = await uploadDocumentContent(session, created, {
      body: req.body,
      contentLength: length,
      contentType: opts.requiredMime ?? contentType,
    });
    return jsonResponse(opts.responseBody(created, uploaded), 201);
  } catch (error) {
    return errorResponse(error, 'upload');
  }
}
