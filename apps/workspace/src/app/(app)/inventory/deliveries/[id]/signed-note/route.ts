import { isGuid } from '@/components/p2/customers/format';
import { getDocument } from '@/components/p2/crm/verification-api';
import { projectVersion } from '@/components/p2/crm/verification-file';
import { createDocument, uploadDocumentContent } from '@/lib/api-kernel';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { ownerUploadResponse } from '@/lib/owner-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The owner type DeliveryOrderOwnerPolicy registers (unit S29). */
const OWNER_TYPE = 'delivery_order';

const bad = (message: string, status = 400): Response =>
  jsonResponse({ error: { message } }, status);

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  const query = new URL(req.url).searchParams;
  const documentId = query.get('documentId') ?? '';
  const versionId = query.get('versionId') ?? '';
  if (![id, documentId, versionId].every((value) => isGuid(value))) {
    return bad('That is not a delivery order, document or file version id.');
  }

  try {
    const document = await getDocument(session, documentId);
    if (
      document.ownerType !== OWNER_TYPE ||
      document.ownerId !== id ||
      document.id !== documentId
    ) {
      return bad('File not found.', 404);
    }
    const version = document.versions.find(
      (candidate) => candidate.id === versionId && candidate.documentId === documentId,
    );
    return version === undefined
      ? bad('File not found.', 404)
      : jsonResponse(projectVersion(version));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return ownerUploadResponse(
    req,
    id,
    { ownerType: OWNER_TYPE, invalidIdMessage: 'That is not a delivery order id.' },
    async ({ session, body, contentLength, contentType, document }) => {
      const created = await createDocument(session, document);
      const version = await uploadDocumentContent(session, created, {
        body,
        contentLength,
        contentType,
      });
      return projectVersion(version);
    },
  );
}
