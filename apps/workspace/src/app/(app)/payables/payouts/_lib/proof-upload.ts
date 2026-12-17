import 'server-only';

import type { Session } from '@/lib/session';

import { uploadProofFile } from '../../_lib/proof-upload';

const UPLOAD_PATH =
  /^\/v1\/payouts\/proof-files\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/content$/i;

export function uploadPayoutProof(
  session: Session,
  file: {
    paymentRequestId: string;
    idempotencyKey: string;
    filename: string;
    mime: string;
    size: number;
    body: ReadableStream<Uint8Array>;
  },
): Promise<string> {
  return uploadProofFile(session, {
    backendPath: '/v1/payouts/proof-files',
    uploadPathPattern: UPLOAD_PATH,
    ownerField: 'paymentRequestId',
    ownerId: file.paymentRequestId,
    idempotencyKey: file.idempotencyKey,
    filename: file.filename,
    mime: file.mime,
    size: file.size,
    body: file.body,
  });
}
