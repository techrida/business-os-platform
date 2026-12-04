import { StartAuthenticatorAppSchema } from '@bos/contracts';

import {
  meFailure,
  meSession,
  noContent,
  readIdToken,
  readJson,
  removeAuthenticatorApp,
  startAuthenticatorApp,
} from '@/lib/api-me';
import { jsonResponse } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * `POST /api/me/security/authenticator-app`: start (or, with `replace`, replace) one's authenticator app. Needs a
 * recent sign-in. Answers the secret to scan; it is shown once and never logged.
 */
export async function POST(req: Request): Promise<Response> {
  const session = await meSession(req);
  if (session instanceof Response) return session;
  const body = await readJson(req, StartAuthenticatorAppSchema);
  if (body instanceof Response) return body;
  try {
    const idToken = await readIdToken(session);
    return jsonResponse(await startAuthenticatorApp(session, body.replace, idToken));
  } catch (err) {
    return meFailure(err, body.replace ? 'locked' : 'start');
  }
}

/** `DELETE /api/me/security/authenticator-app`: remove one's authenticator app. Needs a recent sign-in. */
export async function DELETE(req: Request): Promise<Response> {
  const session = await meSession(req);
  if (session instanceof Response) return session;
  try {
    await removeAuthenticatorApp(session, await readIdToken(session));
    return noContent();
  } catch (err) {
    return meFailure(err, 'locked');
  }
}
