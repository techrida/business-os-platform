import { CreateDocumentBodySchema, IMAGE_MAX_BYTES, IMAGE_MIME } from '@bos/contracts';
import { isUuid, pmErrorResponse, RouteRejection } from '@/app/api/pm/_shared';
import { attachCheckinPhoto } from '@/lib/api-attendance-checkins';
import { createDocument, uploadDocumentContent } from '@/lib/api-kernel';
import { baseMime, decodeFileName } from '@/lib/kernel-ui';
import { forbiddenOrigin, isSameOrigin, jsonResponse, routeSession } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Params): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  try {
    const { id } = await params;
    if (!isUuid(id)) throw new RouteRejection('Check-in not found.', 404);
    const session = await routeSession({ slide: true });
    if (session instanceof Response) return session;

    const contentLength = req.headers.get('content-length');
    if (contentLength === null || !/^\d{1,12}$/.test(contentLength)) {
      throw new RouteRejection('The upload must announce its size.', 411);
    }
    const sizeBytes = Number(contentLength);
    if (sizeBytes > IMAGE_MAX_BYTES) {
      throw new RouteRejection('The photo is larger than 512 KB.', 413);
    }
    if (!req.body || sizeBytes === 0) throw new RouteRejection('That file is empty.');

    const declaredMime = baseMime(req.headers.get('content-type'));
    if (!(IMAGE_MIME as readonly string[]).includes(declaredMime)) {
      throw new RouteRejection('Take a photo, or choose a JPEG, PNG or WebP picture.', 415);
    }
    const parsed = CreateDocumentBodySchema.safeParse({
      ownerType: 'attendance_checkin',
      ownerId: id,
      filename: decodeFileName(req.headers.get('x-file-name')),
      declaredMime,
      sizeBytes,
    });
    if (!parsed.success) throw new RouteRejection('The photo name or type is not allowed.');

    const created = await createDocument(session, parsed.data);
    await uploadDocumentContent(session, created, {
      body: req.body,
      contentLength: sizeBytes,
      contentType: declaredMime,
    });
    const checkin = await attachCheckinPhoto(session, id, { documentId: created.documentId });
    return jsonResponse(checkin, 200);
  } catch (error) {
    return pmErrorResponse(error);
  }
}
