import { removeSecurityKey, meFailure, meSession, noContent, readIdToken } from '@/lib/api-me';
import { jsonResponse } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `DELETE /api/me/security/security-keys/:id`: remove one of one's own security keys. Needs a recent sign-in. */
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await meSession(req);
  if (session instanceof Response) return session;
  const { id } = await params;
  if (id === '' || id.length > 200) {
    return jsonResponse({ error: { message: 'That is not a security key.' } }, 400);
  }
  try {
    await removeSecurityKey(session, id, await readIdToken(session));
    return noContent();
  } catch (err) {
    return meFailure(err, 'locked');
  }
}
