import { ChangeMyPasswordSchema } from '@bos/contracts';

import { changeMyPassword, meFailure, meSession, noContent, readJson } from '@/lib/api-me';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * `POST /api/me/security/password`: change one's password. The current password is the proof, so no fresh sign-in.
 * The passwords never reach a log or an answer.
 */
export async function POST(req: Request): Promise<Response> {
  const session = await meSession(req);
  if (session instanceof Response) return session;
  const body = await readJson(req, ChangeMyPasswordSchema);
  if (body instanceof Response) return body;
  try {
    await changeMyPassword(session, body);
    return noContent();
  } catch (err) {
    return meFailure(err);
  }
}
