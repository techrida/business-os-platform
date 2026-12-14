import type { Request } from 'express';
import { describe, expect, it } from 'vitest';

import { readAttendanceFileBody } from './import-body';

type UploadRequest = Pick<Request, 'headers'> & AsyncIterable<Buffer | string>;

function upload(headers: Record<string, string>, chunks: (Buffer | string)[]): UploadRequest {
  let index = 0;
  return {
    headers,
    [Symbol.asyncIterator]: () => ({
      next: () =>
        Promise.resolve(
          index < chunks.length
            ? { done: false as const, value: chunks[index++]! }
            : { done: true as const, value: undefined },
        ),
    }),
  };
}

async function rejection(
  promise: Promise<unknown>,
): Promise<{ status: number | undefined; code: string | undefined }> {
  try {
    await promise;
  } catch (error) {
    const exception = error as { getStatus?: () => number; getResponse?: () => unknown };
    const response = exception.getResponse?.();
    const code =
      typeof response === 'object' && response !== null && 'code' in response
        ? String(response.code)
        : undefined;
    return { status: exception.getStatus?.(), code };
  }
  throw new Error('the upload reader accepted a body it should refuse');
}

describe('readAttendanceFileBody', () => {
  it('B1 the upload reader caps size and type and keeps bytes', async () => {
    const octet = { 'content-type': 'application/octet-stream' };

    expect(
      await rejection(
        readAttendanceFileBody(upload({ 'content-type': 'application/json' }, [Buffer.from('{}')])),
      ),
    ).toEqual({ status: 415, code: 'unsupported_media_type' });
    expect(
      await rejection(
        readAttendanceFileBody(
          upload({ ...octet, 'content-length': '3000000' }, [Buffer.from('x')]),
        ),
      ),
    ).toEqual({ status: 413, code: 'payload_too_large' });
    expect(
      await rejection(
        readAttendanceFileBody(
          upload(octet, [
            Buffer.alloc(1024 * 1024),
            Buffer.alloc(1024 * 1024),
            Buffer.alloc(1024 * 1024),
          ]),
        ),
      ),
    ).toEqual({ status: 413, code: 'payload_too_large' });

    const bytes = Buffer.from([0xff, 0x00]);
    const kept = await readAttendanceFileBody(upload(octet, [bytes]));
    expect(Buffer.isBuffer(kept)).toBe(true);
    expect(kept.equals(bytes)).toBe(true);
  });
});
