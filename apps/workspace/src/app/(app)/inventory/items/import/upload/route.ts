import { STOCK_IMPORT_MAX_BYTES } from '@bos/contracts';

import { previewStockImport, stockImportFailureMessage } from '@/lib/api-stock-imports';
import { forbiddenOrigin, isSameOrigin, jsonResponse, routeSession } from '@/lib/bff';

export const dynamic = 'force-dynamic';

const MAX_BODY = STOCK_IMPORT_MAX_BYTES + 16_384;
const TOO_LARGE = 'The file is larger than 2 MB. Split it and upload the parts one by one.';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hintedKind(req: Request): 'items' | 'opening_stock' {
  try {
    const referer = req.headers.get('referer');
    if (referer === null) return 'items';
    const from = new URL(referer);
    const current = new URL(req.url);
    if (from.origin !== current.origin || from.pathname !== '/inventory/items/import')
      return 'items';
    const kind = from.searchParams.get('kind');
    return kind === 'opening_stock' ? 'opening_stock' : 'items';
  } catch {
    return 'items';
  }
}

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

const back = (kind: string, message: string): Response =>
  new Response(null, {
    status: 303,
    headers: {
      location: `/inventory/items/import?${new URLSearchParams({ kind, error: message.slice(0, 300) })}`,
      'cache-control': 'no-store',
    },
  });

export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;

  const fallbackKind = hintedKind(req);
  const contentType = req.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType))
    return back(fallbackKind, 'Send the file as a file upload.');
  const length = req.headers.get('content-length');
  if (length !== null && Number(length) > MAX_BODY) return back(fallbackKind, TOO_LARGE);
  const raw = await readBounded(req, MAX_BODY);
  if (raw === null) return back(fallbackKind, TOO_LARGE);

  let form: FormData;
  try {
    form = await new Response(raw as Uint8Array<ArrayBuffer>, {
      headers: { 'content-type': contentType },
    }).formData();
  } catch {
    return back(fallbackKind, 'The upload could not be read.');
  }
  const kind = form.get('kind');
  if (kind !== 'items' && kind !== 'opening_stock') {
    return jsonResponse({ error: { message: 'There is no import of that kind.' } }, 404);
  }

  let warehouseId: string | null = null;
  if (kind === 'opening_stock') {
    const value = form.get('warehouseId');
    if (typeof value !== 'string' || !GUID.test(value)) return back(kind, 'Choose the warehouse.');
    warehouseId = value;
  }

  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return back(kind, 'Choose a CSV file to upload.');
  if (file.size > STOCK_IMPORT_MAX_BYTES) return back(kind, TOO_LARGE);

  try {
    const batch = await previewStockImport(
      session,
      kind,
      file.name || 'import.csv',
      await file.arrayBuffer(),
      warehouseId,
    );
    return new Response(null, {
      status: 303,
      headers: {
        location: `/inventory/items/import?${new URLSearchParams({ kind, batch: batch.id })}`,
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    return back(kind, stockImportFailureMessage(error));
  }
}
