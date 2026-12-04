import { VerifyAuthenticatorAppSchema } from '@bos/contracts';

import { meFailure, meSession, noContent, readJson, verifyAuthenticatorApp } from '@/lib/api-me';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `POST /api/me/security/authenticator-app/verify`: finish the setup with the app's 6-digit code. */
export async function POST(req: Request): Promise<Response> {
  const session = await meSession(req);
  if (session instanceof Response) return session;
  const body = await readJson(req, VerifyAuthenticatorAppSchema);
  if (body instanceof Response) return body;
  try {
    await verifyAuthenticatorApp(session, body);
    return noContent();
  } catch (err) {
    return meFailure(err, 'verify');
  }
}
