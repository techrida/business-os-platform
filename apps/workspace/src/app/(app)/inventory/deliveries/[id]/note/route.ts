import { issueDeliveryNoteLink } from '@/lib/api-deliveries';
import { signedFileResponse } from '@/lib/signed-file-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return signedFileResponse({
    mode: 'download',
    invalid: UUID.test(id) ? null : 'That is not a delivery order id.',
    issueLink: (session) => issueDeliveryNoteLink(session, id),
  });
}
