import { CreateDocumentBodySchema, MAX_UPLOAD_BYTES } from '@bos/contracts';
import { getWorkItem, uploadPmDocument } from '@/lib/api-pm';
import { baseMime, decodeFileName } from '@/lib/kernel-ui';
import { RouteRejection, isUuid, pmRoute } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string }> };

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 201, async (session, { projectId }) => {
    const ownerType = req.headers.get('x-owner-type');
    const ownerId = req.headers.get('x-owner-id') ?? '';
    if (
      (ownerType !== 'pm_work_item' && ownerType !== 'project_shared_document') ||
      !isUuid(ownerId) ||
      (ownerType === 'project_shared_document' && ownerId.toLowerCase() !== projectId.toLowerCase())
    ) {
      throw new RouteRejection('Invalid document owner.');
    }
    const length = req.headers.get('content-length');
    if (length === null || !/^\d{1,12}$/.test(length))
      throw new RouteRejection('The upload must announce its size.', 411);
    if (Number(length) > MAX_UPLOAD_BYTES)
      throw new RouteRejection('That file is larger than 25 MB.', 413);
    if (!req.body || Number(length) === 0) throw new RouteRejection('That file is empty.');
    const parsed = CreateDocumentBodySchema.safeParse({
      ownerType,
      ownerId,
      filename: decodeFileName(req.headers.get('x-file-name')),
      declaredMime: baseMime(req.headers.get('content-type')),
      sizeBytes: Number(length),
    });
    if (!parsed.success) throw new RouteRejection('That file name or type is not allowed.');
    if (ownerType === 'pm_work_item') await getWorkItem(session, projectId, ownerId);
    return uploadPmDocument(session, { ...parsed.data, ownerType }, req.body);
  });
}
