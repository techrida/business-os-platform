import { MAX_UPLOAD_BYTES } from '@bos/contracts';

import { contractUploadResponse } from '../contract-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return contractUploadResponse(req, params, {
    ownerType: 'contract_version',
    ownerParam: 'versionId',
    invalidOwnerMessage: 'That is not a contract version id.',
    missingLengthMessage: 'The file must announce its size.',
    emptyMessage: 'That file is empty.',
    maxBytes: MAX_UPLOAD_BYTES,
    tooLargeMessage: 'That file is larger than 25 MB.',
    noContentMessage: 'The file had no content.',
    invalidMimeMessage: 'That file name or type is not allowed.',
    responseBody: (created, uploaded) => ({
      documentId: created.documentId,
      versionId: created.versionId,
      status: uploaded.status,
    }),
  });
}
