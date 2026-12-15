import { pdfRetryResponse } from '@/lib/pdf-retry-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const path = UUID.test(id)
    ? `/v1/inventory/delivery-orders/${encodeURIComponent(id)}/pdf/retry`
    : null;
  return pdfRetryResponse(req, path, 'That is not a delivery order.');
}
