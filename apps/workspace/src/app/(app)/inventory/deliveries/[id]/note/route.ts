import { isGuid } from '@/components/p2/customers/format';
import { issueDeliveryNoteLink } from '@/lib/api-deliveries';
import { signedFileResponse } from '@/lib/signed-file-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return signedFileResponse({
    mode: 'download',
    invalid: isGuid(id) ? null : 'That is not a delivery order id.',
    issueLink: (session) => issueDeliveryNoteLink(session, id),
  });
}
