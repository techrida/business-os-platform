import {
  ATTENDANCE_IMPORT_FORMATS,
  ATTENDANCE_IMPORT_MAX_BYTES,
  type AttendanceImportFormat,
} from '@bos/contracts';

import { isUuid } from '@/app/api/pm/_shared';
import { ApiError } from '@/lib/api';
import { previewAttendanceImport } from '@/lib/api-attendance-imports';
import { forbiddenOrigin, isSameOrigin, routeSession } from '@/lib/bff';

export const dynamic = 'force-dynamic';

/** Room for the multipart boundaries and part headers around one file of at most the import limit. */
const MAX_BODY = ATTENDANCE_IMPORT_MAX_BYTES + 16_384;
const TOO_LARGE = 'The file is larger than 2 MB. Split it and upload the parts one by one.';
const CHECK_FAILED = 'The file could not be checked. Try again.';
const REPORTED = new Set([400, 404, 409, 413, 415, 422]);

/** Reads the body up to `max` bytes. Null when it is longer, so a lying Content-Length cannot buy memory. */
async function readBounded(req: Request, max: number): Promise<Uint8Array | null> {
  if (req.body === null) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Sends the person back to the imports page with the reason, which the page shows as an alert. */
const back = (message: string): Response =>
  new Response(null, {
    status: 303,
    headers: {
      // encodeURIComponent, not URLSearchParams: a space must be %20, the form the worked examples use.
      location: `/attendance/imports?error=${encodeURIComponent(message.slice(0, 300))}`,
      'cache-control': 'no-store',
    },
  });

function failureMessage(err: unknown): string {
  if (!(err instanceof ApiError) || !REPORTED.has(err.status)) return CHECK_FAILED;
  const body: unknown = err.body;
  if (typeof body !== 'object' || body === null) return CHECK_FAILED;
  const error = (body as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return CHECK_FAILED;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' && message !== '' ? message : CHECK_FAILED;
}

/**
 * `POST /attendance/imports/upload`: the upload form's target. Route handlers get no origin check from Next, so the
 * Origin is checked first. The file is read here with its size capped, handed to the API as raw bytes (the API checks
 * the encoding, the format, every line, the device and the grant to import) and the person is sent on to the preview.
 * Nothing is kept in the workspace: no file on disk, no bucket.
 */
export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;

  const contentType = req.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType))
    return back('Send the file as a file upload.');
  const length = req.headers.get('content-length');
  if (length !== null && Number(length) > MAX_BODY) return back(TOO_LARGE);
  const raw = await readBounded(req, MAX_BODY);
  if (raw === null) return back(TOO_LARGE);
  let file: FormDataEntryValue | null;
  let deviceId: FormDataEntryValue | null;
  let format: FormDataEntryValue | null;
  try {
    const form = await new Response(raw as Uint8Array<ArrayBuffer>, {
      headers: { 'content-type': contentType },
    }).formData();
    file = form.get('file');
    deviceId = form.get('deviceId');
    format = form.get('format');
  } catch {
    return back('The upload could not be read.');
  }

  const device = typeof deviceId === 'string' ? deviceId : '';
  const chosen = typeof format === 'string' ? format : '';
  if (!isUuid(device) || !(ATTENDANCE_IMPORT_FORMATS as readonly string[]).includes(chosen))
    return back('Choose a device and a file format.');
  if (!(file instanceof File) || file.size === 0) return back('Choose a file to upload.');
  if (file.size > ATTENDANCE_IMPORT_MAX_BYTES) return back(TOO_LARGE);

  try {
    const batch = await previewAttendanceImport(
      session,
      {
        deviceId: device,
        format: chosen as AttendanceImportFormat,
        filename: file.name || 'attendance.dat',
      },
      await file.arrayBuffer(),
    );
    return new Response(null, {
      status: 303,
      headers: {
        location: `/attendance/imports/${batch.id}`,
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    return back(failureMessage(err));
  }
}
