import {
  createInventoryOwnerDocument,
  uploadInventoryOwnerDocumentContent,
} from '@/lib/api-kernel';
import { ownerUploadResponse } from '@/lib/owner-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Streams a count sheet to the document store; the owner policy checks count status and upload permission. */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return ownerUploadResponse(
    req,
    id,
    { ownerType: 'stock_count', invalidIdMessage: 'That is not a count id.' },
    async ({ session, body, contentLength, contentType, document }) => {
      const created = await createInventoryOwnerDocument(session, 'counts', id, document);
      await uploadInventoryOwnerDocumentContent(session, 'counts', id, created, {
        body,
        contentLength,
        contentType,
      });
      return { documentId: created.documentId };
    },
  );
}
