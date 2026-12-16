import { getDocument } from '@/components/p2/crm/verification-api';
import { removeDocument } from '@/lib/api-kernel';
import { errorResponse, forbiddenOrigin, isSameOrigin, routeSession } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string; documentId: string }> },
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id, documentId } = await params;
  if (![id, documentId].every((value) => UUID.test(value))) {
    return Response.json(
      { error: { message: 'That is not a delivery order or document id.' } },
      { status: 400 },
    );
  }

  try {
    const document = await getDocument(session, documentId);
    if (
      document.id !== documentId ||
      document.ownerType !== 'delivery_order' ||
      document.ownerId !== id
    ) {
      return Response.json({ error: { message: 'File not found.' } }, { status: 404 });
    }
    await removeDocument(session, documentId);
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'remove');
  }
}
