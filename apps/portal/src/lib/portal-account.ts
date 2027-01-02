import 'server-only';

import { getMe } from './api';
import { ensureDiagBinding } from './diag-binding';
import type { Session } from './session';

/** What the top bar's account button shows: the caller's own picture and name. */
export interface PortalAccount {
  /** The caller's `app.users.id`; null when `/v1/me` does not know it, and then the button does not open. */
  id: string | null;
  name: string;
  imageDocumentId: string | null;
  /** The caller holds `profile.avatar.write`; without it the API refuses a picture, so the dialog offers none. */
  canSetPicture: boolean;
}

/**
 * The caller's account from `/v1/me`, or null when it cannot be read: the page still renders, only without the
 * account button. Logs the error name only (an API error can carry request details).
 */
export async function getAccount(session: Session): Promise<PortalAccount | null> {
  try {
    const me = await getMe(session);
    await ensureDiagBinding(session, me);
    return {
      id: me.id ?? null,
      name: me.displayName?.trim() || 'Your profile',
      imageDocumentId: me.avatarDocumentId ?? null,
      canSetPicture: (me.permissions ?? []).some((p) => p.permission === 'profile.avatar.write'),
    };
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: 'portal.account_read_failed',
        error: err instanceof Error ? err.name : 'unknown',
      }),
    );
    return null;
  }
}
