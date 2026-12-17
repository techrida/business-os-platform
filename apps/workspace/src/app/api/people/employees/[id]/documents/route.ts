import { CreateEmployeeDocumentBodySchema, MAX_UPLOAD_BYTES } from '@bos/contracts';
import { pmRoute, RouteRejection } from '@/app/api/pm/_shared';
import { createEmployeeDocument } from '@/lib/api-employee-documents';
import { uploadDocumentContent } from '@/lib/api-kernel';
import { baseMime, decodeFileName } from '@/lib/kernel-ui';

// A file HR adds to an employee's documents (P7 unit H07). The row and the kernel document are created by the
// API, which also decides who may see the file; this route only answers the plain refusals first and streams the
// bytes to the path the API hands back.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Params = { params: Promise<{ id: string }> };

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 201, async (session, { id }) => {
    const length = req.headers.get('content-length');
    if (length === null || !/^\d{1,12}$/.test(length))
      throw new RouteRejection('The upload must announce its size.', 411);
    if (Number(length) > MAX_UPLOAD_BYTES)
      throw new RouteRejection('That file is larger than 25 MB.', 413);
    if (!req.body || Number(length) === 0) throw new RouteRejection('That file is empty.');
    const query = new URL(req.url).searchParams;
    const parsed = CreateEmployeeDocumentBodySchema.safeParse({
      docTypeId: query.get('docTypeId') ?? '',
      visibility: query.get('visibility') || undefined,
      issuedOn: query.get('issuedOn') || null,
      expiresOn: query.get('expiresOn') || null,
      filename: decodeFileName(req.headers.get('x-file-name')),
      declaredMime: baseMime(req.headers.get('content-type')),
      sizeBytes: Number(length),
    });
    if (!parsed.success) throw new RouteRejection('Check the type, dates and file name.');
    const created = await createEmployeeDocument(session, id, parsed.data);
    const version = await uploadDocumentContent(
      session,
      {
        documentId: created.document.documentId,
        versionId: created.versionId,
        uploadPath: created.uploadPath,
      },
      {
        body: req.body,
        contentLength: parsed.data.sizeBytes,
        contentType: parsed.data.declaredMime,
      },
    );
    return { id: created.document.id, status: version.status };
  });
}
