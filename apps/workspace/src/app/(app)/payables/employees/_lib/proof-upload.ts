import 'server-only';

import type { Session } from '@/lib/session';

import { uploadProofFile } from '../../_lib/proof-upload';

const UPLOAD_PATH =
  /^\/v1\/employee-payables\/proof-files\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/content$/i;

export function uploadEmployeePayoutProof(
  session: Session,
  file: {
    employeeId: string;
    idempotencyKey: string;
    filename: string;
    mime: string;
    size: number;
    body: ReadableStream<Uint8Array>;
  },
): Promise<string> {
  return uploadProofFile(session, {
    backendPath: '/v1/employee-payables/proof-files',
    uploadPathPattern: UPLOAD_PATH,
    ownerField: 'employeeId',
    ownerId: file.employeeId,
    idempotencyKey: file.idempotencyKey,
    filename: file.filename,
    mime: file.mime,
    size: file.size,
    body: file.body,
    putFailureStatus: 502,
    putFailureMessage: () => 'PUT employee payout proof content failed',
  });
}
