import { meFailure, meSession, noContent, sendMyPasswordLink } from '@/lib/api-me';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `POST /api/me/security/password-link`: email a set-password link to someone who has no password. */
export async function POST(req: Request): Promise<Response> {
  const session = await meSession(req);
  if (session instanceof Response) return session;
  try {
    await sendMyPasswordLink(session);
    return noContent();
  } catch (err) {
    return meFailure(err);
  }
}
