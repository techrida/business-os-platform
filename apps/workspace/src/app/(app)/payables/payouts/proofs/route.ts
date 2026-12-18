import { createProofUploadRoute } from '../../_lib/proof-route';
import { uploadPayoutProof } from '../_lib/proof-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = createProofUploadRoute({
  ownerHeaderName: 'x-payment-request-id',
  forbiddenMessage: 'Your roles do not include recording payments made.',
  invalidOwnerMessage: 'Open the payment request again before adding proof.',
  notFoundMessage: 'We could not find that payment request. Reload the page.',
  conflictMessage: 'This payment request cannot take payments now.',
  upload: (session, { ownerId, ...rest }) =>
    uploadPayoutProof(session, { paymentRequestId: ownerId, ...rest }),
});
