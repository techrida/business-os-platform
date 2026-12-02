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
 * A row an earlier cancel closed (kept, inactive, because a record pointed at the person): its ZITADEL user is gone, as
 * cancelling deletes it. A retry of that cancel is done, not a 409.
 */
export async function wasCancelled(
  zitadel: Pick<ZitadelAdminClient, 'getUser'>,
  user: { status: string | null; zitadelUserId: string },
): Promise<boolean> {
  return user.status === 'inactive' && (await zitadel.getUser(user.zitadelUserId)) === null;
}

/**
 * Cancels an open invite in ZITADEL by deleting the user. Deleting, not only removing the grants: ZITADEL's
 * VerifyInviteCode needs the user, so the emailed link dies, and the username and email are free for a later invite. A
 * user already gone (an earlier attempt deleted it) is done; one in another org than `zitadelOrgId` is never deleted
 * (404); one with a sign-in method has accepted the invite (409), and their first request opens the row.
 *
 * ZITADEL has no "delete unless enrolled", and a person can set a password between our read and DeleteUser. So the user
 * is first deactivated (ZITADEL refuses to sign in an inactive user, though it still lets one set a password), then
 * read again: a method that appeared meanwhile means the person accepted, so they are reactivated and keep their
 * account (409). Whatever they enrol after that second read, they could never sign in with, so deleting loses nothing
 * they used.
 *
 * An inactive user is one an earlier attempt deactivated only when the row is still `invited` (the retry carries on from
 * the second read). Behind an active row it is someone an admin closed in ZITADEL: refused (409) and never touched, so
 * a cancel never re-enables anyone. A service (machine) user is never an invitee (404).
 */
export async function deleteOpenInvite(
  zitadel: Pick<
    ZitadelAdminClient,
    'getUser' | 'hasSignInMethod' | 'deactivateUser' | 'reactivateUser' | 'deleteUser'
  >,
  zitadelUserId: string,
  zitadelOrgId: string,
  rowStatus: 'invited' | 'active',
): Promise<void> {
  const user = await zitadel.getUser(zitadelUserId);
  if (!user) return;
  if (user.orgId !== zitadelOrgId || user.machine === true) {
    throw new NotFoundException('User not found');
  }
  if (user.status === 'active') {
    if (await zitadel.hasSignInMethod(zitadelUserId)) throw inviteAccepted();
    await zitadel.deactivateUser(zitadelUserId);
  } else if (rowStatus !== 'invited') {
    throw inviteAccepted();
  }
  if (await zitadel.hasSignInMethod(zitadelUserId)) {
    await zitadel.reactivateUser(zitadelUserId);
    throw inviteAccepted();
  }
  await zitadel.deleteUser(zitadelUserId);
}
