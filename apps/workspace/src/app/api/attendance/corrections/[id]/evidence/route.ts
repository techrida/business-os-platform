import { ownerDocumentHandlers } from '@/app/api/_owner-document';
import { RouteRejection } from '@/app/api/pm/_shared';
import { getAttendanceCorrection } from '@/lib/api-attendance-periods';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

export const { POST, GET } = ownerDocumentHandlers({
  ownerType: 'attendance_correction',
  allowedMime: MIME,
  badMimeMessage: 'Choose a photo or a PDF.',
  async beforeUpload(session, id) {
    const correction = await getAttendanceCorrection(session, id);
    if (correction.status !== 'draft' && correction.status !== 'returned')
      throw new RouteRejection('This correction can no longer be changed. Reload the page.', 409);
  },
});
