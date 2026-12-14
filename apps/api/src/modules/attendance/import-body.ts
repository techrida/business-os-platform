// Reads the raw body of an attendance file upload, with its own 2 MB cap (the API's body parsers handle only JSON and
// forms, apps/api/src/app.setup.ts:63-64). The bytes are kept as they came: the parser decides about UTF-8 and answers
// 422, so nothing here decodes or trims the file.
import { ATTENDANCE_IMPORT_MAX_BYTES } from '@bos/contracts';
import { PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import type { Request } from 'express';

export const ATTENDANCE_IMPORT_CONTENT_TYPES = [
  'application/octet-stream',
  'text/plain',
  'text/csv',
  'text/tab-separated-values',
] as const;

export async function readAttendanceFileBody(
  req: Pick<Request, 'headers'> & AsyncIterable<Buffer | string>,
  maxBytes: number = ATTENDANCE_IMPORT_MAX_BYTES,
): Promise<Buffer> {
  const type = String(req.headers['content-type'] ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase();
  if (!(ATTENDANCE_IMPORT_CONTENT_TYPES as readonly string[]).includes(type))
    throw new UnsupportedMediaTypeException({
      code: 'unsupported_media_type',
      message: 'Send the file as application/octet-stream',
    });
  const tooLarge = () =>
    new PayloadTooLargeException({
      code: 'payload_too_large',
      message: 'The file is larger than 2 MB',
    });
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    size += buf.length;
    if (size > maxBytes) throw tooLarge();
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}
