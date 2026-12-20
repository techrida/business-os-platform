// Reads the raw body of an import upload (.csv, .xlsx or .ods). The API's body parsers cap JSON at 16 KB and ignore
// other types, so the upload is read here, with its own 2 MB cap, and never touches a file or a bucket. The size is
// checked against the Content-Length first and again while reading, so a client that lies is cut off. CSV text is
// decoded by the file reader with a clear UTF-8 refusal; spreadsheet bytes are passed through untouched.
// `readCsvBody` stays for the older CSV-only imports (GL opening, stock imports).
import { PARTY_IMPORT_MAX_BYTES } from '@bos/contracts';
import {
  BadRequestException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request } from 'express';

export const IMPORT_CONTENT_TYPES = [
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/octet-stream',
] as const;

export async function readImportBody(
  req: Pick<Request, 'headers'> & AsyncIterable<Buffer | string>,
  maxBytes: number = PARTY_IMPORT_MAX_BYTES,
): Promise<{ bytes: Buffer; contentType: string }> {
  const type = String(req.headers['content-type'] ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase();
  if (!(IMPORT_CONTENT_TYPES as readonly string[]).includes(type))
    throw new UnsupportedMediaTypeException({
      code: 'unsupported_media_type',
      message: 'Send the file as text/csv, .xlsx or .ods',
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
  return { bytes: Buffer.concat(chunks), contentType: type };
}

export async function readCsvBody(
  req: Pick<Request, 'headers'> & AsyncIterable<Buffer | string>,
  maxBytes: number = PARTY_IMPORT_MAX_BYTES,
): Promise<string> {
  const type = String(req.headers['content-type'] ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase();
  if (type !== 'text/csv')
    throw new UnsupportedMediaTypeException({
      code: 'unsupported_media_type',
      message: 'Send the file as text/csv',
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
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new BadRequestException({
      code: 'bad_request',
      reason: 'import_file_invalid',
      message: 'The file is not UTF-8. Save it as "CSV UTF-8" and upload it again.',
    });
  }
}
