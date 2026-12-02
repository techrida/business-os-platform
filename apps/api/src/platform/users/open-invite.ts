import type { ZitadelAdminClient } from './zitadel-admin.client';

/**
 * An invite nobody has accepted yet: the user cannot sign in any way. ZITADEL v4.20.8 reports a user made by v2
 * CreateUser as USER_STATE_ACTIVE from the start, so the state alone cannot say; an empty
 * ListAuthenticationMethodTypes can. A deactivated or locked user is never an open invite.
 */
export async function isOpenInvite(
  zitadel: Pick<ZitadelAdminClient, 'hasSignInMethod'>,
  user: { id: string; status: string | null },
): Promise<boolean> {
  if (user.status === 'invited') return true;
  if (user.status !== 'active') return false;
  return !(await zitadel.hasSignInMethod(user.id));
}
