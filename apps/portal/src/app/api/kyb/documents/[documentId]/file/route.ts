import { ApiError } from '@/lib/api';
import { openPortalKybDocument } from '@/lib/api-kyb';
import { getSession, type Session } from '@/lib/session';
import { SessionUnavailableError, SESSION_UNAVAILABLE_MESSAGE } from '@/lib/session-unavailable';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ documentId: string }> },
): Promise<Response> {
  let session: Session | null;
  try {
    session = await getSession();
  } catch (err) {
    if (!(err instanceof SessionUnavailableError)) throw err;
    const response = plain(SESSION_UNAVAILABLE_MESSAGE, 503);
    response.headers.set('retry-after', '1');
    return response;
  }
  if (!session) return plain('Sign in to download this document.', 401);
  if (session.orgKind !== 'customer') return plain('Document not found.', 404);
  if (!session.roles.includes('customer_admin')) return plain('Document not found.', 404);

  const { documentId } = await params;
  if (!UUID.test(documentId)) return plain('Document not found.', 404);

  try {
    const file = await openPortalKybDocument(session, documentId);
    const headers = new Headers({
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    for (const name of [
      'content-type',
      'content-disposition',
      'content-length',
      'content-security-policy',
    ] as const) {
      const value = file.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    return new Response(file.body, { status: 200, headers });
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 404 || status === 403) return plain('Document not found.', 404);
    if (status === 401) return plain('Sign in to download this document.', 401);
    if (status === 503) {
      const response = plain('This is busy right now. Please try again in a moment.', 503);
      response.headers.set('retry-after', '1');
      return response;
    }
    return plain('We could not fetch this document just now. Please try again.', 502);
  }
}
