import { ConflictException, NotFoundException } from '@nestjs/common';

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

/** 409 for cancelling the invite of a person who has already accepted it (the UIs show the message). */
export function inviteAccepted(): ConflictException {
  return new ConflictException({
    code: 'invite_accepted',
    message: 'This person has already accepted their invitation.',
  });
}

/**
 * Cancels an open invite in ZITADEL by deleting the user. Deleting, not only removing the grants: ZITADEL's
 * VerifyInviteCode needs the user, so the emailed link dies, and the username and email are free for a later invite. The
 * person never enrolled, so nothing of theirs is lost. A user already gone (an earlier attempt deleted it) is done; one
 * in another org than `zitadelOrgId` is never deleted (404); one with a sign-in method has accepted the invite (409),
 * and their first request opens the row.
 */
export async function deleteOpenInvite(
  zitadel: Pick<ZitadelAdminClient, 'getUser' | 'hasSignInMethod' | 'deleteUser'>,
  zitadelUserId: string,
  zitadelOrgId: string,
): Promise<void> {
  const user = await zitadel.getUser(zitadelUserId);
  if (!user) return;
  if (user.orgId !== zitadelOrgId) throw new NotFoundException('User not found');
  if (await zitadel.hasSignInMethod(zitadelUserId)) throw inviteAccepted();
  await zitadel.deleteUser(zitadelUserId);
}
