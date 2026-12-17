import { isGuid } from '@/components/p2/customers/format';
import { pdfRetryResponse } from '@/lib/pdf-retry-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const path = isGuid(id)
    ? `/v1/inventory/delivery-orders/${encodeURIComponent(id)}/pdf/retry`
    : null;
  return pdfRetryResponse(req, path, 'That is not a delivery order.');
}
