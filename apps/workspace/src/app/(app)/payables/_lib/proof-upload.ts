import 'server-only';

import { streamTwoStepProofUpload } from '@/lib/proof-upload';
import type { Session } from '@/lib/session';

export interface UploadProofFileOptions {
  backendPath: string;
  uploadPathPattern: RegExp;
  ownerField: string;
  ownerId: string;
  idempotencyKey: string;
  filename: string;
  mime: string;
  size: number;
  body: ReadableStream<Uint8Array>;
  putFailureStatus?: number;
  putFailureMessage?: (status: number) => string;
}

export function uploadProofFile(session: Session, opts: UploadProofFileOptions): Promise<string> {
  return streamTwoStepProofUpload(session, {
    startPath: opts.backendPath,
    startBody: {
      [opts.ownerField]: opts.ownerId,
      filename: opts.filename,
      declaredMime: opts.mime,
      sizeBytes: opts.size,
    },
    startHeaders: { 'idempotency-key': opts.idempotencyKey },
    uploadPathPattern: opts.uploadPathPattern,
    mime: opts.mime,
    size: opts.size,
    body: opts.body,
    ...(opts.putFailureStatus === undefined ? {} : { putFailureStatus: opts.putFailureStatus }),
    ...(opts.putFailureMessage === undefined ? {} : { putFailureMessage: opts.putFailureMessage }),
  });
}
