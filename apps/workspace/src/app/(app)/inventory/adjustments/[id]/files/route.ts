import { randomUUID } from 'node:crypto';

import {
  createInventoryOwnerDocument,
  uploadInventoryOwnerDocumentContent,
} from '@/lib/api-kernel';
import { linkStockAdjustmentFile } from '@/lib/api-stock-adjustments';
import { ownerUploadResponse } from '@/lib/owner-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Upload one evidence file to a stock adjustment and link it, in one browser call. Same wire format as the
 * purchase-request upload: the raw file is the body, with its Content-Type and its name in `x-file-name`.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return ownerUploadResponse(
    req,
    id,
    { ownerType: 'stock_adjustment', invalidIdMessage: 'That is not an adjustment id.' },
    async ({ session, body, contentLength, contentType, document }) => {
      const created = await createInventoryOwnerDocument(session, 'adjustments', id, document);
      await uploadInventoryOwnerDocumentContent(session, 'adjustments', id, created, {
        body,
        contentLength,
        contentType,
      });
      return linkStockAdjustmentFile(session, id, { documentId: created.documentId }, randomUUID());
    },
  );
}
