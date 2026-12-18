import { ownerDocumentHandlers } from '@/app/api/_owner-document';
import { RouteRejection } from '@/app/api/pm/_shared';
import { getExpenseClaim } from '@/lib/api-expenses';

// Receipt photos of an expense claim. The API's owner policy is the real check (`expense.claim` over the
// claim's employee, claim in draft or returned); this route answers the plain refusals first.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const RECEIPT_MIME: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];

export const { POST, GET } = ownerDocumentHandlers({
  ownerType: 'expense_claim',
  allowedMime: RECEIPT_MIME,
  badMimeMessage: 'Take a photo, or choose a JPEG, PNG or WebP picture.',
  requireVersionId: true,
  async beforeUpload(session, id) {
    const claim = await getExpenseClaim(session, id);
    if (claim.status !== 'draft' && claim.status !== 'returned')
      throw new RouteRejection('This claim can no longer be changed. Reload the page.', 409);
  },
});
