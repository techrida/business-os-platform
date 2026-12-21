import 'server-only';

import { streamTwoStepProofUpload } from '@/lib/proof-upload';
import type { Session } from '@/lib/session';

const UPLOAD_PATH = /^\/v1\/tax\/proof-files\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/content$/i;

export function uploadTaxProof(
  session: Session,
  file: {
    ownerType: 'tax_return' | 'tax_payment';
    taxReturnId?: string;
    filename: string;
    mime: string;
    size: number;
    body: ReadableStream<Uint8Array>;
  },
): Promise<string> {
  return streamTwoStepProofUpload(session, {
    startPath: '/v1/tax/proof-files',
    startBody: {
      ownerType: file.ownerType,
      ...(file.ownerType === 'tax_return' ? { taxReturnId: file.taxReturnId } : {}),
      filename: file.filename,
      declaredMime: file.mime,
      sizeBytes: file.size,
    },
    uploadPathPattern: UPLOAD_PATH,
    mime: file.mime,
    size: file.size,
    body: file.body,
  });
}
