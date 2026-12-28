// UsersService: the UserDirectory port (U1) plus the k-users API from P1-PLAN §6.2.
// Serves the NFR "authorization decisions use current data": the tenancy interceptor resolves every
// caller through resolve() here. The logic lives in UserMirror (no authz imports, so the worker can
// use it); this class adapts it to the port U1 injects, and repairs a half-finished invite.
import type { AccessLevel, AdminUsersQuery, FlaggedUser, RoleKey } from '@bos/contracts';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { lockAccessRevision } from '../../modules/access-settings/access-revision';
import { UserDirectory } from '../authz/user-directory';
import { AuditService } from '../audit/audit.service';
import { DB, type Db, type DbTransaction } from '../db/db.module';
import { type Actor, READ_ONLY, type TxOptions, type TxScope, withTx } from '../db/tx';
import { deleteOpenInvite, inviteAccepted, isOpenInvite, wasCancelled } from './open-invite';
import { SignOutMarks, signOutBeforeReopen } from './sign-out-marks';
import { type InvitedUser, type InviteInput, type ResolvedUser, UserMirror } from './user-mirror';
import {
  assertFounderLeaseHeld,
  assertWithinOperationDeadline,
  IDENTITY_REVIEW_REQUIRED,
  IDENTITY_REVIEW_RESOLVED,
  isDefiniteRefusal,
  withFounderRemovalLease,
} from './identity-reconcile';
import { type IdpOrgRow, type ListedUsers, type UserRow, UsersStore } from './users.store';
import {
  type SecondFactorsRemoved,
  SecondFactorsResetIncomplete,
  ZitadelAdminClient,
  ZitadelHttpError,
  ZitadelNotConfiguredError,
  type MirroredStatus,
  type ZitadelUser,
} from './zitadel-admin.client';

export interface InvitePlacement {
  departmentId: string | null;
  level: AccessLevel;
}

// Takes the access-revision lock and/or user row lock before the first audited write, matching
// DepartmentsAdminService, AccessSettingsService, UserMirror.apply and UserLocks.whileLockHeld.
const AFTER_ACCESS_LOCK: TxOptions = { audit: 'lazy' };

/** The flag's audit row is written just after the flag; this much earlier still reaches it (clock skew). */
const FLAG_AUDIT_SKEW_MS = 60_000;
/** Flagged people whose reasons are read at the same time; each read is one person's audit rows. */
const FLAG_REASON_BATCH = 10;

/** Checks the caller may cancel this invite, in the given transaction; `carriesRoles` when the invite grants roles. */
export type CancelAccessCheck = (
  tx: DbTransaction,
  invite: { carriesRoles: boolean },
) => Promise<void>;

/** The answers where ZITADEL refused the change itself; 401, 403 and 429 are about the api's own access or load. */
const IDENTITY_REFUSALS: ReadonlySet<number> = new Set([400, 404, 409, 412]);
const identityLogger = new Logger('UsersService');

/**
 * A ZITADEL call whose failure reaches the admin: a refusal (400, 404, 409, 412) is a 409 and anything else a 503, never
 * with ZITADEL's text, which can carry identity data; the log line holds only the path, status and ZITADEL code. A
 * missing provisioner token passes through for the controller's 503.
 */
async function identityCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw identityError(error);
  }
}

/** What identityCall throws for a failed ZITADEL call (see there). */
function identityError(error: unknown): unknown {
  if (error instanceof ZitadelNotConfiguredError) return error;
  if (error instanceof ZitadelHttpError) {
    identityLogger.warn(
      `ZITADEL ${error.path} answered ${error.status} (${error.code ?? 'no code'})`,
    );
  }
  if (error instanceof ZitadelHttpError && IDENTITY_REFUSALS.has(error.status)) {
    return new ConflictException({
      code: 'identity_refused',
      message: 'The sign-in service did not accept this change. Reload the page and try again.',
    });
  }
  return new ServiceUnavailableException('The sign-in service did not answer. Try again.');
}

/** A two-step reset needs a person who signed up and is not deactivated; a locked person is allowed. */
function assertSignedUpAndNotDeactivated(status: MirroredStatus | null, locked: boolean): void {
  if (status === 'invited') {
    throw new ConflictException('This user has not accepted their invitation yet');
  }
  if (status === 'inactive' && !locked) throw new ConflictException('This user is deactivated');
}

/** The mirror row a two-step reset may touch: a visible staff user of the tenant (404), not the caller (409). */
function assertTwoStepResettable(
  user: UserRow | null,
  staffIdpOrgId: string,
  actor: Actor,
): asserts user is UserRow {
  // A hidden row (a service user, the first-instance admin) is not in the directory, so it is not found either.
  if (!user || user.idpOrgId !== staffIdpOrgId || user.hiddenReason != null) {
    throw new NotFoundException('User not found');
  }
  if (user.id === actor.id) {
    throw new ConflictException({
      code: 'own_account',
      message: 'You cannot reset your own two-step sign-in.',
    });
  }
  assertSignedUpAndNotDeactivated(user.status, Boolean(user.lockReason));
}

/** The mirror row a resend may email: a visible staff user of the tenant still at `invited`. */
function assertInvitable(user: UserRow | null, staffIdpOrgId: string): asserts user is UserRow {
  if (!user || user.idpOrgId !== staffIdpOrgId || user.hiddenReason != null) {
    throw new NotFoundException('User not found');
  }
  if (user.status === 'active') throw inviteAccepted();
  if (user.status !== 'invited') throw new ConflictException('This user is deactivated');
}

@Injectable()
export class UsersService extends UserDirectory {
  private readonly logger = new Logger(UsersService.name);
  private readonly activityAttempts = new Map<string, number>();
  private activityInFlight = 0;

  constructor(
    private readonly mirror: UserMirror,
    private readonly store: UsersStore,
    private readonly zitadel: ZitadelAdminClient,
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly signOuts: SignOutMarks,
  ) {
    super();
  }

  resolve(i: { zitadelUserId: string; tenantId: string; idpOrgId: string }): Promise<ResolvedUser> {
    return this.mirror.resolve(i);
  }

  userIdsWithRole(scope: TxScope, role: RoleKey, q?: Db | DbTransaction): Promise<string[]> {
    return this.mirror.userIdsWithRole(scope, role, q);
  }

  override userIdsWithRoles(
    scope: TxScope,
    roles: readonly RoleKey[],
    q?: Db | DbTransaction,
  ): Promise<Map<RoleKey, string[]>> {
    return this.mirror.userIdsWithRoles(scope, roles, q);
  }

  emailOf(userId: string, q?: Db | DbTransaction): Promise<string | null> {
    return this.mirror.emailOf(userId, q);
  }

  syncUser(zitadelUserId: string): Promise<void> {
    return this.mirror.syncUser(zitadelUserId).then(() => undefined);
  }

  reconcile(): Promise<{ scanned: number; changed: number }> {
    return this.mirror.reconcile();
  }

  list(scope: TxScope, q: AdminUsersQuery): Promise<ListedUsers> {
    return this.mirror.list(scope, q);
  }

  /**
   * Staff users flagged for identity review, with why: the reason on the newest `identity.review_required` audit row
   * of each person, read tenant-wide (a flag raised in another entity still shows its reason). Each person's own audit
   * rows are read, a few people at a time, so no tenant history is too long. A person whose audit row was never
   * written (it is recorded in its own transaction), or whose read fails, has no reason: the list itself never fails
   * because of it.
   */
  async listFlagged(scope: TxScope): Promise<FlaggedUser[]> {
    const flagged = await this.store.listFlagged(scope);
    if (flagged.length === 0) return [];
    const reasons = await this.flagReasons(scope, flagged).catch((error: unknown) => {
      this.logger.warn(`Could not read flag reasons (kind=${(error as Error)?.name ?? 'unknown'})`);
      return new Map<string, string>();
    });
    return flagged.map((user) => ({ ...user, reason: reasons.get(user.id) ?? null }));
  }

  private async flagReasons(
    scope: TxScope,
    flagged: readonly { id: string; flaggedAt: string | null }[],
  ): Promise<Map<string, string>> {
    const reasons = new Map<string, string>();
    let failed = 0;
    for (let start = 0; start < flagged.length; start += FLAG_REASON_BATCH) {
      const batch = flagged.slice(start, start + FLAG_REASON_BATCH);
      const results = await Promise.allSettled(batch.map((user) => this.flagReasonOf(scope, user)));
      for (const [i, result] of results.entries()) {
        if (result.status === 'fulfilled') {
          if (result.value !== null) reasons.set(batch[i]!.id, result.value);
        } else {
          failed += 1;
        }
      }
    }
    if (failed > 0) {
      this.logger.warn(
        `Could not read the flag reason of ${failed} of ${flagged.length} flagged people`,
      );
    }
    return reasons;
  }

  /** The reason on one person's newest flag row, or null when there is none or it has no text reason. */
  private async flagReasonOf(
    scope: TxScope,
    user: { id: string; flaggedAt: string | null },
  ): Promise<string | null> {
    const at = user.flaggedAt === null ? Number.NaN : Date.parse(user.flaggedAt);
    const from = Number.isNaN(at) ? undefined : new Date(at - FLAG_AUDIT_SKEW_MS);
    const events = await this.audit.list(scope, {
      entityType: 'users',
      entityId: user.id,
      tenantWide: true,
      order: 'desc',
      from,
      limit: 500,
    });
    const newest = events.find((e) => e.action === IDENTITY_REVIEW_REQUIRED);
    const text = (newest?.meta as { reason?: unknown } | null | undefined)?.reason;
    return typeof text === 'string' ? text : null;
  }

  summary(scope: TxScope) {
    return this.store.summary(scope);
  }

  override recordActivity(scope: TxScope, actor: Actor): void {
    const key = `${scope.tenantId}:${actor.id}`;
    const now = Date.now();
    if ((this.activityAttempts.get(key) ?? 0) > now || this.activityInFlight >= 2) return;

    this.activityAttempts.delete(key);
    if (this.activityAttempts.size >= 10_000) {
      const oldest = this.activityAttempts.keys().next();
      if (!oldest.done) this.activityAttempts.delete(oldest.value);
    }
    this.activityAttempts.set(key, now + 5 * 60_000);
    this.activityInFlight += 1;
    void this.store
      .recordActivity(scope, actor)
      .catch(() => this.logger.warn('Could not record staff activity'))
      .finally(() => {
        this.activityInFlight -= 1;
      });
  }

  async sendPasswordReset(scope: TxScope, actor: Actor, userId: string): Promise<void> {
    const org = await this.store.staffIdpOrgOf(scope.tenantId);
    const target = await this.store.findById(this.db, scope, userId);
    if (!org || !target || target.idpOrgId !== org.idpOrgId) {
      throw new NotFoundException('User not found');
    }
    if (target.status === 'inactive') {
      throw new ConflictException('This user is deactivated');
    }
    // ZITADEL refuses a password reset for USER_STATE_INITIAL (Errors.User.NotInitialised): an
    // invited user has no password yet and finishes the invitation instead.
    if (target.status === 'invited') {
      throw new ConflictException('This user has not accepted their invitation yet');
    }
    // Check the source of truth as well as the mirror. Reconcile can lag behind deactivation.
    const live = await this.passwordResetProviderCall(() =>
      this.zitadel.getUser(target.zitadelUserId),
    );
    if (!live || live.orgId !== org.zitadelOrgId) throw new NotFoundException('User not found');
    if (live.status !== 'active' || !live.email) {
      throw new ConflictException('This user cannot receive a password reset email');
    }
    // Commit the request audit before calling the provider. The event describes the admin's
    // request, so it stays accurate even if the external email request fails or times out.
    await withTx(this.db, scope, actor, (tx) =>
      this.audit.record(tx, {
        action: 'users.password_reset_requested',
        entityType: 'users',
        entityId: target.id,
      }),
    );
    await this.passwordResetProviderCall(() =>
      this.zitadel.sendPasswordReset(target.zitadelUserId),
    );
  }

  /**
   * Resets a staff person's two-step sign-in (they lost their authenticator): ZITADEL removes every second factor and
   * passkey and ends their sessions, and their workspace and portal sessions end too (a lost phone that is still signed
   * in stops working), so they set it up again at their next sign-in. Their status and roles stay.
   *   (A) short READ_ONLY tx: the caller's live grant, then the person: a visible staff user of the tenant (404), not
   *       the caller (409), not invited or deactivated (409; a locked person is allowed).
   *   (B) ZITADEL reads, no tx open: the same user in the staff org and human (404), not invited or deactivated there
   *       (409), and a password or identity-provider sign-in left once the passkeys are gone (409 no_password).
   *   (C) short tx: the live grant again, the person re-read with the guards of (A), then the request audit, committed
   *       before any ZITADEL write.
   *   (D) ZITADEL removes, no tx open, then the person is signed out of every workspace and portal session (also when a
   *       remove failed partway); then a short tx audits what was removed: `users.two_step_reset`, or
   *       `users.two_step_reset_incomplete` with what is already gone when ZITADEL stopped partway or the sessions
   *       could not be ended.
   * A retry after a failure in (D) finishes the job: the client treats a factor already gone as removed.
   */
  async resetTwoStep(
    scope: TxScope,
    actor: Actor,
    userId: string,
    assertAccess?: (tx: DbTransaction) => Promise<void>,
  ): Promise<void> {
    const { target, org } = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        if (assertAccess) await assertAccess(tx);
        const found = await this.store.staffIdpOrgOf(scope.tenantId, tx);
        const user = await this.store.findById(tx, scope, userId);
        if (!found) throw new NotFoundException('User not found');
        assertTwoStepResettable(user, found.idpOrgId, actor);
        return { target: user, org: found };
      },
      READ_ONLY,
    );

    const live = await identityCall(() => this.zitadel.getUser(target.zitadelUserId));
    if (!live || live.orgId !== org.zitadelOrgId || live.machine === true) {
      throw new NotFoundException('User not found');
    }
    // The mirror can lag ZITADEL: a person it already holds deactivated or invited is refused too.
    assertSignedUpAndNotDeactivated(live.status, live.locked === true);
    const methods = await identityCall(() =>
      this.zitadel.authenticationMethodTypes(target.zitadelUserId),
    );
    // Without a password or an identity provider, removing the passkeys leaves no way to sign in, and the invite repair
    // could turn the person back into an open invite.
    if (
      !methods.includes('AUTHENTICATION_METHOD_TYPE_PASSWORD') &&
      !methods.includes('AUTHENTICATION_METHOD_TYPE_IDP')
    ) {
      throw new ConflictException({
        code: 'no_password',
        message:
          'This person signs in with a passkey only. Removing it would leave no way to sign in. Send them a password reset email first.',
      });
    }

    // The request is recorded before ZITADEL changes anything, so it stays on record if the removes fail.
    await withTx(this.db, scope, actor, async (tx) => {
      if (assertAccess) await assertAccess(tx);
      // The person may have been deactivated or removed from the directory while ZITADEL was being read.
      assertTwoStepResettable(await this.store.findById(tx, scope, userId), org.idpOrgId, actor);
      await this.audit.record(tx, {
        action: 'users.two_step_reset_requested',
        entityType: 'users',
        entityId: target.id,
      });
    });
    let removed: SecondFactorsRemoved | null = null;
    let failure: unknown = null;
    try {
      removed = await this.zitadel.resetSecondFactors(target.zitadelUserId);
    } catch (error) {
      if (error instanceof SecondFactorsResetIncomplete) removed = error.removed;
      failure = error instanceof SecondFactorsResetIncomplete ? error.failure : error;
    }
    // Whatever ZITADEL managed, the person's open workspace and portal sessions end.
    const appSessionsEnded = await this.signOuts.signOutEverywhere(target.zitadelUserId).then(
      () => true,
      () => {
        identityLogger.warn('Ending the sessions after a two-step reset failed');
        return false;
      },
    );
    if (removed !== null) {
      const finished = failure === null && appSessionsEnded;
      await withTx(this.db, scope, actor, (tx) =>
        this.audit.record(tx, {
          action: finished ? 'users.two_step_reset' : 'users.two_step_reset_incomplete',
          entityType: 'users',
          entityId: target.id,
          after: finished ? removed : { ...removed, appSessionsEnded },
        }),
      );
    }
    // ZITADEL's failure is what the admin hears: a refusal is a 409, anything else a 503.
    if (failure !== null) throw identityError(failure);
    if (!appSessionsEnded) {
      throw new ServiceUnavailableException(
        'Their two-step sign-in was reset, but their open sessions could not be ended. Try again.',
      );
    }
  }

  /**
   * Sends the invite email again to a staff user who has not accepted their invitation yet. The mirror row must be
   * `invited`; ZITADEL must hold an open invite too (a user v2 CreateUser makes reads `active` from the start, so an
   * active user with no sign-in method is still an open invite). 404 for anyone who is not a visible staff user of the
   * tenant, 409 for a person who accepted or was deactivated, or whose ZITADEL state is unknown. The request is audited
   * before the provider call, like a password reset; the caller's live grant is re-checked before any ZITADEL call and
   * again before the audit commits.
   */
  async resendInvite(
    scope: TxScope,
    actor: Actor,
    userId: string,
    assertAccess?: (tx: DbTransaction) => Promise<void>,
  ): Promise<void> {
    const { target, org } = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        if (assertAccess) await assertAccess(tx);
        const org = await this.store.staffIdpOrgOf(scope.tenantId, tx);
        const target = await this.store.findById(tx, scope, userId);
        if (!org) throw new NotFoundException('User not found');
        assertInvitable(target, org.idpOrgId);
        return { target, org };
      },
      READ_ONLY,
    );

    const live = await this.inviteEmailProviderCall(() =>
      this.zitadel.getUser(target.zitadelUserId),
    );
    if (!live || live.orgId !== org.zitadelOrgId || live.machine === true) {
      throw new NotFoundException('User not found');
    }
    if (live.status === 'inactive') throw new ConflictException('This user is deactivated');
    if (live.status === 'active') {
      const hasSignInMethod = await this.inviteEmailProviderCall(() =>
        this.zitadel.hasSignInMethod(target.zitadelUserId),
      );
      if (hasSignInMethod) throw inviteAccepted();
    } else if (live.status !== 'invited') {
      throw new ConflictException('This user cannot receive an invitation email');
    }
    if (!live.email) {
      throw new ConflictException('This user cannot receive an invitation email');
    }

    await withTx(this.db, scope, actor, async (tx) => {
      if (assertAccess) await assertAccess(tx);
      const current = await this.store.findById(tx, scope, userId);
      assertInvitable(current, org.idpOrgId);
      await this.audit.record(tx, {
        action: 'users.invite_resent',
        entityType: 'users',
        entityId: current.id,
      });
    });
    await this.inviteEmailProviderCall(() => this.zitadel.sendInviteCode(target.zitadelUserId));
  }

  private async inviteEmailProviderCall<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch {
      // Provider failure details can contain identity data. Keep them out of logs and responses.
      throw new ServiceUnavailableException('Could not send an invitation email. Try again.');
    }
  }

  private async passwordResetProviderCall<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch {
      // Provider failure details can contain identity data. Keep them out of logs and responses.
      throw new ServiceUnavailableException('Could not request a password reset email. Try again.');
    }
  }

  /**
   * Invites a user (and optionally places them in a department at a level, F1-Q50) with ZITADEL called outside any
   * transaction:
   *   (A) short READ_ONLY tx (when granting access): lock access-revision, check live grant, validate placement.
   *   (B) ZITADEL createHuman + setGrants + sendInviteCode (or finish an earlier open invite on 409).
   *   (C) short tx: re-lock access-revision, re-check live grant and placement, write mirror + membership + roles.
   * If (C) fails, shrinks the grants to what the database still allows and never deletes the identity (FU8; never
   * throwing), then rethrows the original error.
   */
  async invite(
    scope: TxScope,
    actor: Actor,
    b: InviteInput,
    placement: InvitePlacement | null = null,
    assertAccess?: (tx: DbTransaction) => Promise<void>,
  ): Promise<InvitedUser> {
    // One identity change at a time per tenant: the lease keeps two invites (or an invite and a role set) from running
    // their ZITADEL calls and writes interleaved.
    return withFounderRemovalLease(
      this.store,
      scope.tenantId,
      () => this.inviteOnce(scope, actor, b, placement, assertAccess),
      undefined,
      this.mirror.settleOutstandingRemoval(scope, actor),
    );
  }

  private async inviteOnce(
    scope: TxScope,
    actor: Actor,
    b: InviteInput,
    placement: InvitePlacement | null,
    assertAccess?: (tx: DbTransaction) => Promise<void>,
  ): Promise<InvitedUser> {
    const assignsAccess = b.roles.length > 0 || placement !== null;
    const org = assignsAccess
      ? await withTx(
          this.db,
          scope,
          actor,
          async (tx) => {
            await lockAccessRevision(tx, scope.tenantId);
            if (assertAccess) await assertAccess(tx);
            const found = await this.store.staffIdpOrgOf(scope.tenantId, tx);
            if (!found) throw new NotFoundException('Organization not found');
            if (placement !== null) await this.assertPlacement(tx, scope, placement);
            return found;
          },
          READ_ONLY,
        )
      : await this.staffOrgOf(scope.tenantId);

    const prepared = await this.prepareInviteInZitadel(scope, actor, org, b);

    try {
      const userId = await withTx(
        this.db,
        scope,
        actor,
        async (tx) => {
          // The lease must still be held (a stalled invite that was taken over writes nothing). Taken in the order every
          // access write takes: the access lock, then the lease row.
          await lockAccessRevision(tx, scope.tenantId);
          await assertFounderLeaseHeld(tx);
          if (assignsAccess && assertAccess) await assertAccess(tx);
          const entityId =
            placement !== null ? await this.assertPlacement(tx, scope, placement) : null;
          if (!prepared.created) {
            const existing = await this.store.findByZitadelId(tx, prepared.zitadelUserId, true);
            if (existing && existing.status !== 'invited') {
              throw new ConflictException('A user with this email already exists');
            }
          }
          const id = await this.mirror.writeInvitedUser(tx, org, scope, prepared.zitadelUserId, b);
          if (placement !== null && entityId !== null) {
            await this.store.placeMembership(tx, scope.tenantId, entityId, id, placement);
            await this.store.bumpAuthzVersion(tx, scope);
          }
          return id;
        },
        AFTER_ACCESS_LOCK,
      );
      return { userId, zitadelUserId: prepared.zitadelUserId, created: prepared.created };
    } catch (error) {
      await this.mirror.flagFailedInvite(scope, actor, org, prepared, b);
      throw error;
    }
  }

  /**
   * Resolves a person flagged for identity review (a failed or ambiguous write to ZITADEL left their state unsure): reads
   * ZITADEL again (the user and the grants; any unreadable answer is a 503 and nothing changes), then in one transaction
   * checks the flag is still the one read (409 otherwise), writes the status, lock and roles ZITADEL holds, clears the
   * flag and records the audit row. The caller invalidates authz after this resolves.
   */
  async resolveIdentityReview(
    scope: TxScope,
    actor: Actor,
    userId: string,
    assertAccess?: (tx: DbTransaction) => Promise<void>,
  ): Promise<void> {
    // Under the tenant's identity lease, like every other identity change: a resolve never reads ZITADEL while a status
    // action or role set is half done, and never writes over one.
    return withFounderRemovalLease(
      this.store,
      scope.tenantId,
      () => this.resolveIdentityReviewOnce(scope, actor, userId, assertAccess),
      undefined,
      this.mirror.settleOutstandingRemoval(scope, actor),
    );
  }

  private async resolveIdentityReviewOnce(
    scope: TxScope,
    actor: Actor,
    userId: string,
    assertAccess?: (tx: DbTransaction) => Promise<void>,
  ): Promise<void> {
    const target = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await lockAccessRevision(tx, scope.tenantId);
        if (assertAccess) await assertAccess(tx);
        const org = await this.store.staffIdpOrgOf(scope.tenantId, tx);
        const found = await this.store.findById(tx, scope, userId);
        if (!org || !found || found.idpOrgId !== org.idpOrgId) {
          throw new NotFoundException('User not found');
        }
        if (found.identityReviewRequired !== true) {
          throw new ConflictException({
            code: 'wrong_status',
            message: 'This person is not waiting for a review.',
          });
        }
        return { user: found, org };
      },
      READ_ONLY,
    );

    // ZITADEL (the user and the grants) is read and validated first, with no transaction open. An unreadable answer is
    // a 503 and the flag stays set.
    const plan = await this.mirror.prepareResolve(target.org, target.user);
    // The resolve may reopen the person (ZITADEL holds them active).
    await signOutBeforeReopen(this.signOuts, target.user.zitadelUserId);

    // One transaction: the same flag must still be pending, then the mirror update, the flag clear and the audit commit
    // together. A flag that changed meanwhile is a 409.
    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await lockAccessRevision(tx, scope.tenantId);
        await assertFounderLeaseHeld(tx);
        if (assertAccess) await assertAccess(tx);
        const before = await this.mirror.commitResolve(
          tx,
          target.org,
          scope,
          userId,
          target.user,
          plan,
        );
        await this.audit.record(tx, {
          action: IDENTITY_REVIEW_RESOLVED,
          entityType: 'users',
          entityId: before.id,
          before: { reviewRequired: true, status: before.status },
          after: { reviewRequired: false, status: plan.next.status },
          meta: { zitadel: { status: plan.read.status, locked: plan.read.locked === true } },
        });
      },
      AFTER_ACCESS_LOCK,
    );
  }

  /**
   * Cancels the invite of a person who has not accepted it, under the tenant's identity lease:
   *   (A) short READ_ONLY tx: the row is a staff user of the tenant (404), invited or active, not inactive (409
   *       invite_accepted). An active row is an open invite too when its person never enrolled (deactivated, then
   *       reactivated before accepting): (B) decides by the sign-in methods.
   *       `assertAccess` learns whether the invite carries roles: cancelling those needs the grant that sent them.
   *   (B) ZITADEL, no tx open: deletes the user unless they already have a sign-in method (409).
   *   (C) short tx: re-reads the row under its lock, then deletes it with its roles and memberships (or closes it when a
   *       record points at the person), audited, and bumps the authz version.
   * A retry after a partial failure finishes the job: (B) treats a missing ZITADEL user as done, (C) a missing row. A
   * retry after a success that kept the row closed is done too (wasCancelled). The caller invalidates authz after this
   * resolves.
   */
  async cancelInvite(
    scope: TxScope,
    actor: Actor,
    userId: string,
    assertAccess?: CancelAccessCheck,
  ): Promise<void> {
    return withFounderRemovalLease(
      this.store,
      scope.tenantId,
      () => this.cancelInviteOnce(scope, actor, userId, assertAccess),
      undefined,
      this.mirror.settleOutstandingRemoval(scope, actor),
    );
  }

  private async cancelInviteOnce(
    scope: TxScope,
    actor: Actor,
    userId: string,
    assertAccess?: CancelAccessCheck,
  ): Promise<void> {
    const target = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await lockAccessRevision(tx, scope.tenantId);
        const org = await this.store.staffIdpOrgOf(scope.tenantId, tx);
        const found = await this.store.findById(tx, scope, userId);
        if (!org || !found || found.idpOrgId !== org.idpOrgId) {
          if (assertAccess) await assertAccess(tx, { carriesRoles: false });
          throw new NotFoundException('User not found');
        }
        // Role sets take the same lease, so the roles read here still hold in (C).
        const carriesRoles =
          (await this.store.rolesOf(tx, scope.tenantId, userId)).length > 0 ||
          // A department or level shapes access as roles do, and sending it needs the same grant (D50).
          (await this.store.membershipsOf(tx, scope.tenantId, userId)).some(
            (m) => m.departmentId !== null || (m.level !== undefined && m.level !== 'staff'),
          );
        if (assertAccess) await assertAccess(tx, { carriesRoles });
        // An active row is an open invite only if the invite repair would take it too: never a request, a flag or a
        // Founder role. A seeded Founder may have no sign-in method yet must never be cancelled.
        if (found.status === 'active' && !(await this.store.isReopenCandidate(tx, userId))) {
          throw inviteAccepted();
        }
        return { ...found, zitadelOrgId: org.zitadelOrgId, carriesRoles };
      },
      READ_ONLY,
    );
    if (target.status !== 'invited' && target.status !== 'active') {
      if (await wasCancelled(this.zitadel, target)) return;
      throw inviteAccepted();
    }

    await deleteOpenInvite(this.zitadel, target.zitadelUserId, target.zitadelOrgId, target.status);

    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await lockAccessRevision(tx, scope.tenantId);
        await assertFounderLeaseHeld(tx);
        if (assertAccess) await assertAccess(tx, { carriesRoles: target.carriesRoles });
        const current = await this.store.findById(tx, scope, userId, true);
        if (!current || current.idpOrgId !== target.idpOrgId) return;
        if (current.status !== 'invited' && current.status !== 'active') {
          this.logger.warn(
            `Cancelled invite ${userId}: the ZITADEL user is deleted but the row is ${current.status}`,
          );
          throw inviteAccepted();
        }
        const removed = await this.store.removeInvitedUser(tx, scope, current);
        await this.audit.record(tx, {
          action: 'users.invite_cancelled',
          entityType: 'users',
          entityId: current.id,
          meta: { userId: current.id, zitadelUserId: current.zitadelUserId, removed },
        });
        await this.store.bumpAuthzVersion(tx, scope);
      },
      AFTER_ACCESS_LOCK,
    );
  }

  /**
   * Whether `placement` fits a new person (F1-Q50), returning the default entity they are placed in. A head needs a
   * department; the department must be active, in the default entity, and without a head (changing a head goes
   * through Departments, which shows what the change does). The invite calls it in (A) and again in (C).
   */
  async assertPlacement(
    tx: DbTransaction,
    scope: TxScope,
    placement: InvitePlacement,
  ): Promise<string> {
    if (placement.level === 'head' && placement.departmentId === null) {
      throw new BadRequestException({
        code: 'validation',
        message: 'Choose a department for a department head.',
        details: { departmentId: 'Choose a department for a department head.' },
      });
    }
    const entityId = await this.store.defaultEntityOf(scope.tenantId, tx);
    if (!entityId) throw new NotFoundException('Organization not found');
    if (placement.departmentId !== null) {
      const department = await this.store.departmentForPlacement(
        tx,
        scope.tenantId,
        placement.departmentId,
      );
      if (!department || department.organizationId !== entityId) {
        throw new UnprocessableEntityException({
          code: 'unprocessable',
          message: 'That department is not available for new people. Choose another one.',
          details: { departmentId: 'Choose another department.' },
        });
      }
      if (department.status !== 'active') {
        throw new UnprocessableEntityException({
          code: 'unprocessable',
          message: `${department.name} is retired. Choose another department.`,
          details: { departmentId: 'Choose another department.' },
        });
      }
      if (placement.level === 'head' && department.headUserId !== null) {
        throw new ConflictException({
          code: 'department_has_head',
          message: `${department.name} already has a head. Add this person at another level, then change the head in Departments.`,
        });
      }
    }
    return entityId;
  }

  setRoles(
    scope: TxScope,
    actor: Actor,
    userId: string,
    roles: RoleKey[],
    assertAccess?: (tx: DbTransaction) => Promise<void>,
  ): Promise<void> {
    return this.mirror.setRoles(scope, actor, userId, roles, assertAccess);
  }

  private async staffOrgOf(tenantId: string): Promise<IdpOrgRow> {
    const org = await this.store.staffIdpOrgOf(tenantId);
    if (!org) throw new NotFoundException('Organization not found');
    return org;
  }

  /**
   * Creates the ZITADEL user, sets grants and sends the invite code with no transaction open. On 409 from
   * createHuman, walks the org for an open invite (an earlier half-finished attempt) and finishes its missing steps;
   * an email that belongs to a user who finished sign-up stays a 409.
   */
  private async prepareInviteInZitadel(
    scope: TxScope,
    actor: Actor,
    org: IdpOrgRow,
    b: InviteInput,
  ): Promise<{ zitadelUserId: string; created: boolean }> {
    let zitadelUserId: string | null = null;
    // Set when createHuman failed without a definite answer (a timeout or a 5xx): ZITADEL may have made the person
    // and no id came back, so the org is searched for them below, like after a 409.
    let ambiguous: Error | null = null;
    assertWithinOperationDeadline();
    try {
      zitadelUserId = await this.zitadel.createHuman(org.zitadelOrgId, b);
    } catch (error) {
      if (error instanceof ZitadelHttpError && error.status === 409) {
        // Walks the org below for the open invite.
      } else if (isDefiniteRefusal(error)) {
        throw error;
      } else {
        ambiguous = error instanceof Error ? error : new Error('createHuman failed');
      }
    }
    if (zitadelUserId !== null) {
      await this.finishInviteSteps(scope, actor, org, b, zitadelUserId, true);
      return { zitadelUserId, created: true };
    }

    // The original error when createHuman gave no answer and the search finds nothing (or cannot run).
    const conflict = ambiguous ?? new ConflictException('A user with this email already exists');
    let open: ZitadelUser | null;
    try {
      open = await this.findOpenInvite(org.zitadelOrgId, b.email);
    } catch (error) {
      throw ambiguous ?? (error instanceof Error ? error : new Error('open-invite lookup failed'));
    }
    if (!open) throw conflict;
    // Marked before the person is read: from here neither a sync (user-mirror.ts apply) nor a first sign-in
    // (UserDirectory.resolve) can open them, so a person read as invited below stays invited until this invite
    // commits. A person opened just before this line is seen below, before any grant changes.
    await this.store.markInvitePending(open.id);
    const row = await this.store.findByZitadelId(this.db, open.id);
    if (row && row.status !== 'invited') {
      await this.forgetInviteMarker(scope, actor, open.id);
      throw conflict;
    }

    // The same steps as a first invite, in the same order. Each one is safe to repeat: setGrants replaces the whole
    // set, and sendInviteCode resends the invite link.
    await this.finishInviteSteps(scope, actor, org, b, open.id, false);
    return { zitadelUserId: open.id, created: false };
  }

  /** Clears the invite-pending marker of a person this invite turned out not to own (they accepted an earlier invite). */
  private async forgetInviteMarker(
    scope: TxScope,
    actor: Actor,
    zitadelUserId: string,
  ): Promise<void> {
    try {
      await withTx(
        this.db,
        scope,
        actor,
        (tx) => this.store.clearInvitePending(tx, zitadelUserId),
        AFTER_ACCESS_LOCK,
      );
    } catch {
      identityLogger.warn(
        'users.invite: could not clear the invite marker of a person who accepted an earlier invite; an admin resolves them',
      );
    }
  }

  /**
   * Grants and invite mail for an identity that exists. A failure here may have changed ZITADEL (part of the grants, a
   * mail sent): the person is closed and flagged, with no roles in the database, and nothing is undone in ZITADEL.
   */
  private async finishInviteSteps(
    scope: TxScope,
    actor: Actor,
    org: IdpOrgRow,
    b: InviteInput,
    zitadelUserId: string,
    created: boolean,
  ): Promise<void> {
    try {
      // Marked before the first grant or mail: if every database write of this invite fails, no sign-in can create or
      // activate a row for this identity. Cleared in the transaction that writes the invited row.
      await this.store.markInvitePending(zitadelUserId);
      assertWithinOperationDeadline();
      // An invite with no roles needs no admin.roles.write, so it must not strip the grants an open invite already has.
      if (created || b.roles.length > 0) {
        await this.zitadel.setGrants(zitadelUserId, org.zitadelOrgId, b.roles);
      }
      assertWithinOperationDeadline();
      await this.zitadel.sendInviteCode(zitadelUserId);
    } catch (error) {
      await this.mirror.flagFailedInvite(scope, actor, org, { zitadelUserId }, b);
      throw error;
    }
  }

  /** ZITADEL has no lookup by email in our client, so walk the org's pages for an open invite. */
  private async findOpenInvite(zitadelOrgId: string, email: string): Promise<ZitadelUser | null> {
    const wanted = email.toLowerCase();
    let cursor: string | null = null;
    do {
      const page = await this.zitadel.listUsers(zitadelOrgId, cursor);
      const hit = page.users.find((u) => u.email?.toLowerCase() === wanted);
      if (hit) return (await isOpenInvite(this.zitadel, hit)) ? hit : null;
      cursor = page.nextCursor;
    } while (cursor !== null);
    return null;
  }
}
