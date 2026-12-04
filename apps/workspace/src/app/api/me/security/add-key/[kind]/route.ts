import { AddKeyKindSchema } from '@bos/contracts';

import { addKeyLink, meFailure, meSession, readIdToken } from '@/lib/api-me';
import { jsonResponse } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * `POST /api/me/security/add-key/:kind`: the sign-in host's page that registers a new passkey or security key. Needs
 * a recent sign-in, which also refreshes the sign-in host's own session that page reads the person from.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ kind: string }> },
): Promise<Response> {
  const session = await meSession(req);
  if (session instanceof Response) return session;
  const kind = AddKeyKindSchema.safeParse((await params).kind);
  if (!kind.success) {
    return jsonResponse({ error: { message: 'That is not a kind of key.' } }, 400);
  }
  try {
    return jsonResponse(await addKeyLink(session, kind.data, await readIdToken(session)));
  } catch (err) {
    return meFailure(err);
  }
}
