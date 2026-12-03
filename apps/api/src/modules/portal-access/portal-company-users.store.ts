// Company-user mutations share the existing tenant identity lease with identity sync and admin
// operations. The lease serializes preflight, provider calls and the mirror across API instances
// without holding a database connection or transaction during ZITADEL calls. A busy lease returns
// 409 after the bounded wait; the mirror transaction fences out a holder that lost its lease. Unsettled Founder removals
// must be handled by the identity reconciler (this path refuses them rather than clearing them).
// The service rechecks the acting admin in both the mirror and ZITADEL under the lease, so any
// permitted removal of another active admin leaves the acting admin active even if the mirror lags.
import type { CustomerPortalRoleKey, PortalCompanyUser } from '@bos/contracts';
import { idempotencyKeys, idpOrgs, userRoles, users } from '@bos/db';
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { withTx } from '../../platform/db/tx';
import { canonicalSha256 } from '../../platform/hashing/canonical-json';
import {
  assertFounderLeaseHeld,
  withFounderRemovalLease,
} from '../../platform/users/identity-reconcile';
import { inviteAccepted } from '../../platform/users/open-invite';
import { UsersStore } from '../../platform/users/users.store';
import { lockAccessRevision } from '../access-settings/access-revision';
import type { MirroredStatus } from '../../platform/users/zitadel-admin.client';
import type { PortalAccessCallerInfo } from './portal-access.caller';
import type { PortalAccessStep } from './portal-access.types';

export const companyUserNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'User not found' });

export interface CompanyUser {
  dto: PortalCompanyUser;
  zitadelUserId: string;
  status: MirroredStatus;
}

const COMMAND = 'portal.company_user.invite';

@Injectable()
export class PortalCompanyUsersStore {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly usersStore: UsersStore,
    private readonly audit: AuditService,
  ) {}

  async company(caller: PortalAccessCallerInfo): Promise<CompanyUsersSession> {
    const [org] = await this.db
      .select({ idpOrgId: idpOrgs.id, zitadelOrgId: idpOrgs.zitadelOrgId })
      .from(idpOrgs)
      .where(
        and(
          eq(idpOrgs.tenantId, caller.principal.tenantId),
          eq(idpOrgs.partyId, caller.principal.partyId!),
          eq(idpOrgs.kind, 'customer'),
        ),
      );
    if (!org || org.idpOrgId !== caller.principal.idpOrgId) throw companyUserNotFound();
    return new CompanyUsersSession(this.db, this.usersStore, this.audit, caller, org);
  }

  async mutate<T>(
    caller: PortalAccessCallerInfo,
    fn: (session: CompanyUsersSession) => Promise<T>,
  ): Promise<T> {
    return withFounderRemovalLease(this.usersStore, caller.scope.tenantId, async () =>
      fn(await this.company(caller)),
    );
  }
}

export class CompanyUsersSession {
  constructor(
    private readonly db: Db,
    private readonly usersStore: UsersStore,
    private readonly audit: AuditService,
    private readonly caller: PortalAccessCallerInfo,
    readonly org: { idpOrgId: string; zitadelOrgId: string },
  ) {}

  async list(q: Db | DbTransaction = this.db): Promise<CompanyUser[]> {
    const rows = await q
      .select({ user: users, role: userRoles.roleKey })
      .from(users)
      .innerJoin(
        userRoles,
        and(eq(userRoles.userId, users.id), eq(userRoles.tenantId, users.tenantId)),
      )
      .where(
        and(
          eq(users.tenantId, this.caller.scope.tenantId),
          eq(users.idpOrgId, this.org.idpOrgId),
          inArray(userRoles.roleKey, ['customer_user', 'customer_admin']),
        ),
      )
      .orderBy(users.id, userRoles.roleKey);
    const result = new Map<string, CompanyUser>();
    for (const { user, role } of rows) {
      // A user carrying both portal grants reads as the more privileged of the two.
      if (result.has(user.id) || !user.email) continue;
      result.set(user.id, {
        dto: {
          id: user.id,
          email: user.email,
          displayName: user.displayName || user.email,
          role: role as CustomerPortalRoleKey,
          status: user.status === 'inactive' ? 'disabled' : user.status,
          invitedAt: user.createdAt.toISOString(),
          lastLoginAt: user.lastActiveAt?.toISOString() ?? null,
        },
        zitadelUserId: user.zitadelUserId,
        status: user.status,
      });
    }
    return [...result.values()];
  }

  async isMirrored(zitadelUserId: string): Promise<boolean> {
    const user = await this.usersStore.findByZitadelId(this.db, zitadelUserId);
    if (user && user.idpOrgId !== this.org.idpOrgId) throw companyUserNotFound();
    return user !== null;
  }

  async replay(
    key: string,
    body: unknown,
  ): Promise<{ status: number; response: PortalCompanyUser } | null> {
    const { scope, actor } = this.caller;
    const [row] = await this.db
      .select()
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.tenantId, scope.tenantId),
          eq(idempotencyKeys.organizationId, scope.organizationId),
          eq(idempotencyKeys.actorId, actor.id),
          eq(idempotencyKeys.command, COMMAND),
          eq(idempotencyKeys.key, key),
        ),
      );
    if (!row) return null;
    if (!row.requestHash.equals(canonicalSha256(body))) {
      throw new UnprocessableEntityException(
        'This Idempotency-Key was already used for a different request',
      );
    }
    if (row.status === null) throw new ConflictException('The first request did not finish');
    return { status: row.status, response: row.response as PortalCompanyUser };
  }

  async requested(action: string, meta: Record<string, unknown>): Promise<void> {
    await withTx(this.db, this.caller.scope, this.caller.actor, (tx) =>
      this.audit.record(tx, {
        action,
        entityType: 'customer',
        entityId: this.caller.principal.partyId!,
        meta,
      }),
    );
  }

  async finishInvite(
    key: string,
    body: unknown,
    input: {
      zitadelUserId: string;
      email: string;
      displayName: string;
      status: MirroredStatus;
      role: CustomerPortalRoleKey;
      steps: PortalAccessStep[];
    },
  ): Promise<{ status: number; response: PortalCompanyUser }> {
    const { scope, actor } = this.caller;
    return withTx(this.db, scope, actor, async (tx) => {
      await lockAccessRevision(tx, scope.tenantId);
      await assertFounderLeaseHeld(tx);
      return withIdempotency(tx, { command: COMMAND, key, body }, async (q) => {
        const existing = await this.usersStore.findByZitadelId(q, input.zitadelUserId, true);
        if (existing && existing.idpOrgId !== this.org.idpOrgId) throw companyUserNotFound();
        const id =
          existing?.id ??
          (await this.usersStore.insertUser(q, scope, { ...input, idpOrgId: this.org.idpOrgId }));
        await this.usersStore.replaceRoles(q, scope, id, [input.role]);
        await this.usersStore.bumpAuthzVersion(q, scope);
        await this.steps(q, id, input.steps);
        return { status: 201, response: await this.dto(q, id) };
      });
    });
  }

  async finishUpdate(
    user: CompanyUser,
    role: CustomerPortalRoleKey,
    status: MirroredStatus,
    steps: PortalAccessStep[],
  ): Promise<PortalCompanyUser> {
    const { scope, actor } = this.caller;
    return withTx(this.db, scope, actor, async (q) => {
      await lockAccessRevision(q, scope.tenantId);
      await assertFounderLeaseHeld(q);
      const existing = await this.usersStore.findById(q, scope, user.dto.id, true);
      if (!existing || existing.idpOrgId !== this.org.idpOrgId) throw companyUserNotFound();
      await this.usersStore.updateUser(q, existing.id, {
        email: existing.email,
        displayName: existing.displayName,
        status,
        ...(status !== existing.status ? { lock: null } : {}),
      });
      await this.usersStore.replaceRoles(q, scope, existing.id, [role]);
      await this.usersStore.bumpAuthzVersion(q, scope);
      await this.steps(q, existing.id, steps);
      return this.dto(q, existing.id);
    });
  }

  /**
   * The database half of a cancelled invitation, after ZITADEL deleted the user: removes the row with its role and
   * memberships (or closes it when a record points at the person), audited, and bumps the authz version. A row already
   * gone is done (a retry); one no longer invited is 409, though the ZITADEL user is already deleted.
   */
  /** Whether an active colleague may still be an open invite: never a request, a flag or a Founder role. */
  isOpenInviteCandidate(userId: string): Promise<boolean> {
    return this.usersStore.isReopenCandidate(this.db, userId);
  }

  async finishCancelInvite(user: CompanyUser): Promise<void> {
    const { scope, actor } = this.caller;
    await withTx(this.db, scope, actor, async (q) => {
      await lockAccessRevision(q, scope.tenantId);
      await assertFounderLeaseHeld(q);
      const existing = await this.usersStore.findById(q, scope, user.dto.id, true);
      if (!existing || existing.idpOrgId !== this.org.idpOrgId) return;
      if (existing.status !== 'invited' && existing.status !== 'active') {
        new Logger(CompanyUsersSession.name).warn(
          `Cancelled invite ${existing.id}: the ZITADEL user is deleted but the row is ${existing.status}`,
        );
        throw inviteAccepted();
      }
      const removed = await this.usersStore.removeInvitedUser(q, scope, existing);
      await this.audit.record(q, {
        action: 'portal.company_user.invite_cancelled',
        entityType: 'customer',
        entityId: this.caller.principal.partyId!,
        meta: { userId: existing.id, zitadelUserId: existing.zitadelUserId, removed },
      });
      await this.usersStore.bumpAuthzVersion(q, scope);
    });
  }

  private async steps(q: DbTransaction, userId: string, steps: PortalAccessStep[]): Promise<void> {
    for (const step of steps) {
      await this.audit.record(q, {
        action: step.action,
        entityType: 'customer',
        entityId: this.caller.principal.partyId!,
        meta: { userId, ...step.meta },
      });
    }
  }

  private async dto(q: DbTransaction, userId: string): Promise<PortalCompanyUser> {
    const user = (await this.list(q)).find((u) => u.dto.id === userId);
    if (!user) throw companyUserNotFound();
    return user.dto;
  }
}
