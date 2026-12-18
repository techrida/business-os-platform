import { CreateDocumentBodySchema, MAX_UPLOAD_BYTES } from '@bos/contracts';

import { isUuid, pmRoute, RouteRejection } from '@/app/api/pm/_shared';
import { createDocument, uploadDocumentContent } from '@/lib/api-kernel';
import { getPmDocument, pmFileView } from '@/lib/api-pm';
import type { Session } from '@/lib/session';
import { baseMime, decodeFileName } from '@/lib/kernel-ui';

export type OwnerDocumentParams = { params: Promise<{ id: string }> };

export interface OwnerDocumentConfig {
  ownerType: string;
  allowedMime: readonly string[];
  badMimeMessage: string;
  requireVersionId?: boolean;
  beforeUpload: (session: Session, id: string) => Promise<void>;
}

export function ownerDocumentHandlers(config: OwnerDocumentConfig) {
  function POST(req: Request, { params }: OwnerDocumentParams) {
    return pmRoute(req, params, 201, async (session, { id }) => {
      await config.beforeUpload(session, id);
      const length = req.headers.get('content-length');
      if (length === null || !/^\d{1,12}$/.test(length))
        throw new RouteRejection('The upload must announce its size.', 411);
      if (Number(length) > MAX_UPLOAD_BYTES)
        throw new RouteRejection('That file is larger than 25 MB.', 413);
      if (!req.body || Number(length) === 0) throw new RouteRejection('That file is empty.');
      const parsed = CreateDocumentBodySchema.safeParse({
        ownerType: config.ownerType,
        ownerId: id,
        filename: decodeFileName(req.headers.get('x-file-name')),
        declaredMime: baseMime(req.headers.get('content-type')),
        sizeBytes: Number(length),
      });
      if (!parsed.success) throw new RouteRejection('That file name or type is not allowed.');
      if (!config.allowedMime.includes(parsed.data.declaredMime))
        throw new RouteRejection(config.badMimeMessage, 415);
      const created = await createDocument(session, parsed.data);
      const version = await uploadDocumentContent(session, created, {
        body: req.body,
        contentLength: parsed.data.sizeBytes,
        contentType: parsed.data.declaredMime,
      });
      return pmFileView(version);
    });
  }

  function GET(req: Request, { params }: OwnerDocumentParams) {
    return pmRoute(req, params, 200, async (session, { id }) => {
      const query = new URL(req.url).searchParams;
      const documentId = query.get('documentId') ?? '';
      const versionId = query.get('versionId');
      const invalidVersion = config.requireVersionId
        ? versionId === null || !isUuid(versionId)
        : versionId !== null && !isUuid(versionId);
      if (!isUuid(documentId) || invalidVersion) throw new RouteRejection('Invalid document.');
      const doc = await getPmDocument(session, documentId);
      if (doc.ownerType !== config.ownerType || doc.ownerId !== id.toLowerCase())
        throw new RouteRejection('Document not found.', 404);
      const version =
        versionId === null
          ? doc.versions[0]
          : doc.versions.find((v) => v.id === versionId.toLowerCase());
      if (!version) throw new RouteRejection('Document version not found.', 404);
      return pmFileView(version);
    });
  }

  return { POST, GET };
}
