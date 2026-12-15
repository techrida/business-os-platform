import { SIGNATURE_IMAGE_MAX_BYTES } from '@bos/contracts';

import { ApiError } from '@/lib/api';
import { getEnv } from '@/lib/env';
import { uploadSignatureImage } from '@/lib/api.contracts';
import { SessionUnavailableError, SESSION_UNAVAILABLE_MESSAGE } from '@/lib/session-unavailable';
import { getSession, type Session } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function reply(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (req.headers.get('origin') !== new URL(getEnv().PORTAL_PUBLIC_URL).origin)
    return reply({ error: 'Forbidden' }, 403);
  let session: Session | null;
  try {
    session = await getSession();
  } catch (error) {
    if (!(error instanceof SessionUnavailableError)) throw error;
    const response = reply({ error: SESSION_UNAVAILABLE_MESSAGE }, 503);
    response.headers.set('retry-after', '1');
    return response;
  }
  if (!session) return reply({ error: 'Sign in to sign this contract.' }, 401);
  if (session.orgKind !== 'customer') return reply({ error: 'Contract not found.' }, 404);
  const { id } = await params;
  if (!UUID.test(id)) return reply({ error: 'Contract not found.' }, 404);
  const mime = (req.headers.get('content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase();
  if (mime !== 'image/png') return reply({ error: 'Send a PNG signature.' }, 415);
  const size = Number(req.headers.get('content-length') ?? '');
  if (!Number.isSafeInteger(size) || size < 1)
    return reply({ error: 'The drawing is empty.' }, 422);
  if (size > SIGNATURE_IMAGE_MAX_BYTES)
    return reply({ error: 'The drawing is too large. Clear it and draw again.' }, 422);
  if (req.body === null) return reply({ error: 'The drawing is empty.' }, 422);
  try {
    const documentId = await uploadSignatureImage(session, id, { size, body: req.body });
    return reply({ documentId }, 201);
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 0;
    if (status === 401) return reply({ error: 'Sign in to sign this contract.' }, 401);
    if (status === 403 || status === 404) return reply({ error: 'Contract not found.' }, 404);
    if (status === 413)
      return reply({ error: 'The drawing is too large. Clear it and draw again.' }, 422);
    if (status >= 400 && status < 500)
      return reply({ error: 'The signature could not be read. Draw it again.' }, 422);
    return reply({ error: 'The signature could not be uploaded. Draw it again.' }, 502);
  }
}
