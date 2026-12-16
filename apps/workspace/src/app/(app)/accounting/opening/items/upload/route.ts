import { PARTY_IMPORT_MAX_BYTES } from '@bos/contracts';

import { previewOpeningItems } from '@/lib/api-gl-opening';
import { forbiddenOrigin, isSameOrigin, routeSession } from '@/lib/bff';

import { openingFailure } from '../../_lib/failure';

export const dynamic = 'force-dynamic';

const MAX_BODY = PARTY_IMPORT_MAX_BYTES + 16_384;
const TOO_LARGE = 'The file is larger than 2 MB. Split it and upload the parts one by one.';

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

const back = (message: string): Response =>
  new Response(null, {
    status: 303,
    headers: {
      location: `/accounting/opening?${new URLSearchParams({ error: message.slice(0, 300) })}`,
      'cache-control': 'no-store',
    },
  });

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
  try {
    const form = await new Response(raw as Uint8Array<ArrayBuffer>, {
      headers: { 'content-type': contentType },
    }).formData();
    file = form.get('file');
  } catch {
    return back('The upload could not be read.');
  }
  if (!(file instanceof File) || file.size === 0) return back('Choose a CSV file to upload.');
  if (file.size > PARTY_IMPORT_MAX_BYTES) return back(TOO_LARGE);

  try {
    const batch = await previewOpeningItems(
      session,
      file.name || 'opening-items.csv',
      await file.arrayBuffer(),
    );
    return new Response(null, {
      status: 303,
      headers: {
        location: `/accounting/opening?import=${encodeURIComponent(batch.id)}`,
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    return back(openingFailure(err, 'upload').message);
  }
}
