import { ownerDocumentHandlers } from '@/app/api/_owner-document';
import { RouteRejection } from '@/app/api/pm/_shared';
import { getLeaveRequest } from '@/lib/api-leave';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

export const { POST, GET } = ownerDocumentHandlers({
  ownerType: 'leave_request',
  allowedMime: MIME,
  badMimeMessage: 'Choose a photo or a PDF.',
  async beforeUpload(session, id) {
    const request = await getLeaveRequest(session, id);
    if (request.status !== 'draft' && request.status !== 'returned')
      throw new RouteRejection(
        'This leave request can no longer be changed. Reload the page.',
        409,
      );
    if (!request.evidenceUploadAllowed)
      throw new RouteRejection('Show the paper to HR. No file is stored.', 409);
  },
});
