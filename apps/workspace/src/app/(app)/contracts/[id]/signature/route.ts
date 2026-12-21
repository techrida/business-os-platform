import { SIGNATURE_IMAGE_MAX_BYTES } from '@bos/contracts';

import { contractUploadResponse } from '../contract-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return contractUploadResponse(req, params, {
    ownerType: 'contract_signer',
    ownerParam: 'signerId',
    invalidOwnerMessage: 'That is not a signer id.',
    missingLengthMessage: 'The drawing must announce its size.',
    emptyMessage: 'The drawing is empty.',
    maxBytes: SIGNATURE_IMAGE_MAX_BYTES,
    tooLargeMessage: 'That drawing is too large.',
    noContentMessage: 'The drawing had no content.',
    requiredMime: 'image/png',
    invalidMimeMessage: 'Send the drawing as a PNG image.',
    defaultFilename: 'signature.png',
    responseBody: (created) => ({ documentId: created.documentId }),
  });
}
