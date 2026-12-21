import { createProofUploadRoute } from '../../_lib/proof-route';
import { uploadEmployeePayoutProof } from '../_lib/proof-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = createProofUploadRoute({
  ownerHeaderName: 'x-employee-id',
  forbiddenMessage: 'Your roles do not include employee payments.',
  invalidOwnerMessage: 'Open the employee payables page again before adding proof.',
  notFoundMessage: 'We could not find that employee. Reload the page.',
  conflictMessage: 'Nothing is waiting for payment for this employee.',
  upload: (session, { ownerId, ...rest }) =>
    uploadEmployeePayoutProof(session, { employeeId: ownerId, ...rest }),
});
