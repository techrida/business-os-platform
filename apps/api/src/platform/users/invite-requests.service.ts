// User invite requests with permission-escalation approval.
//
// An invite whose requested roles (or the caller's lack of admin.roles.write) go beyond what the caller clearly
// holds is queued in app.user_invite_requests with status pending_approval. Eligible approvers are active founders,
// or active staff in the entity holding admin.users.invite + admin.roles.write and a superset of the requested
// grants; the requester is never their own approver. Every grant check reads the live role rows inside a
// transaction (RoleCache / UsersStore), never the sign-in token alone.
//
// ZITADEL is always called outside a transaction: the approval first moves the row to approved_sending in a short
// write transaction, UsersService.invite runs with no tx open, and the final write marks sent, links
// employees.user_id when the request came from Add employee, and notifies the requester. A failure puts the row back
// to pending_approval so the approver can retry cleanly.
import {
  ACCESS_SCOPE_RANK,
  type AccessLevel,
  type AccessScope,
  type CreateInviteRequestBody,
  type InviteRequestDto,
  type InviteRequestList,
  type InviteRequestListQuery,
  type InviteRequestRejectBody,
  type InviteRequestSubmitResponse,
  type InviteRequestDecisionResponse,
  type Permission,
  type RoleKey,
} from '@bos/contracts';
import { employees, userInviteRequests } from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';

import { AuditService } from '../audit/audit.service';
import { assertLiveGrant, liveGrantsOf, type LiveGrantDeps } from '../authz/live-grants';
import { RoleCache } from '../authz/role-cache';
import { DB, type Db, type DbTransaction } from '../db/db.module';
import { updateVersioned } from '../db/idempotency';
import { type Actor, READ_ONLY, type TxScope, withTx } from '../db/tx';
import { NotifyService } from '../notify/notify.service';
import type { InvitedUser, InviteInput } from './user-mirror';
import { UsersService } from './users.service';
import { type UserRow, UsersStore } from './users.store';

type InviteRequestRow = typeof userInviteRequests.$inferSelect;

type DenyReason = 'no_permission' | 'inactive_user';

const forbidden = (reason: DenyReason): ForbiddenException =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });

const inviteRequestNotFound = (): NotFoundException =>
  new NotFoundException({ code: 'not_found', message: 'Invitation request not found' });

const notPending = (): ConflictException =>
  new ConflictException({
    code: 'invite_request_not_pending',
    message: 'This invitation request is no longer waiting for approval',
  });

/** True when any requested permission/scope is missing or narrower than what the caller holds. */
function exceeds(
  callerGrants: ReadonlyMap<Permission, AccessScope>,
  requestedGrants: ReadonlyMap<Permission, AccessScope>,
): boolean {
  for (const [permission, scope] of requestedGrants) {
    const held = callerGrants.get(permission);
    if (held === undefined) return true;
    if ((ACCESS_SCOPE_RANK[held] ?? -1) < (ACCESS_SCOPE_RANK[scope] ?? -1)) return true;
  }
  return false;
}

interface LiveCaller {
  status: UserRow['status'] | null;
  roles: readonly RoleKey[];
  grants: ReadonlyMap<Permission, AccessScope>;
}

@Injectable()
export class InviteRequestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly store: UsersStore,
    private readonly roleCache: RoleCache,
    private readonly users: UsersService,
    private readonly notify: NotifyService,
    private readonly audit: AuditService,
  ) {}

  private deps(tx: DbTransaction, cache?: ReturnType<RoleCache['tableOn']>): LiveGrantDeps {
    const grantsFor: LiveGrantDeps['grants']['grantsFor'] = (
      tenantId,
      organizationId,
      roles,
      level = 'staff',
      on,
    ) =>
      cache
        ? cache.grantsFor(tenantId, organizationId, roles, level)
        : this.roleCache.grantsFor(tenantId, organizationId, roles, level, on ?? tx);
    return { users: this.store, grants: { grantsFor } };
  }

  private async liveCaller(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    cache?: ReturnType<RoleCache['tableOn']>,
  ): Promise<LiveCaller> {
    if (actor.kind !== 'user') throw forbidden('no_permission');
    const live = await liveGrantsOf(tx, this.deps(tx, cache), scope, actor.id);
    if (live.status === null) throw forbidden('no_permission');
    if (live.status !== 'active') throw forbidden('inactive_user');
    return live;
  }

  private requestedGrants(
    tx: DbTransaction,
    scope: TxScope,
    roles: readonly RoleKey[],
    level: AccessLevel,
    cache?: ReturnType<RoleCache['tableOn']>,
  ): Promise<ReadonlyMap<Permission, AccessScope>> {
    return cache
      ? cache.grantsFor(scope.tenantId, scope.organizationId, roles, level)
      : this.roleCache.grantsFor(scope.tenantId, scope.organizationId, roles, level, tx);
  }

  /** The caller's lacks-role-write / founder / superset escalation rule. */
  private needsApproval(
    caller: LiveCaller,
    roles: readonly RoleKey[],
    requestedGrants: ReadonlyMap<Permission, AccessScope>,
  ): boolean {
    const isFounder = caller.roles.includes('founder');
    if (!caller.grants.has('admin.roles.write')) return true;
    if (roles.includes('founder') && !isFounder) return true;
    return exceeds(caller.grants, requestedGrants);
  }

  /** Whether `live` may decide this request: active founder, or invite + roles.write + a superset of its grants. */
  private isEligibleApprover(
    live: LiveCaller,
    roles: readonly RoleKey[],
    requestedGrants: ReadonlyMap<Permission, AccessScope>,
  ): boolean {
    if (live.status !== 'active') return false;
    const isFounder = live.roles.includes('founder');
    if (roles.includes('founder') && !isFounder) return false;
    if (isFounder) return true;
    if (!live.grants.has('admin.users.invite') || !live.grants.has('admin.roles.write'))
      return false;
    return !exceeds(live.grants, requestedGrants);
  }

  private toDto(
    row: InviteRequestRow,
    flags: { canApprove: boolean; canCancel: boolean },
  ): InviteRequestDto {
    return {
      id: row.id,
      employeeId: row.employeeId,
      email: row.email,
      givenName: row.givenName,
      familyName: row.familyName,
      roles: row.roles as RoleKey[],
      departmentId: row.departmentId,
      level: row.level,
      status: row.status,
      requestedBy: row.requestedBy,
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      rejectionReason: row.rejectionReason,
      resultingUserId: row.resultingUserId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      canApprove: flags.canApprove,
      canCancel: flags.canCancel,
    };
  }

  private async findRow(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: boolean,
  ): Promise<InviteRequestRow | null> {
    const query = tx
      .select()
      .from(userInviteRequests)
      .where(and(eq(userInviteRequests.tenantId, scope.tenantId), eq(userInviteRequests.id, id)));
    const [row] = lock ? await query.for('update') : await query;
    return row ?? null;
  }

  private async assertPlacement(
    tx: DbTransaction,
    scope: TxScope,
    body: Pick<CreateInviteRequestBody, 'departmentId' | 'level'>,
  ): Promise<void> {
    const level: AccessLevel = body.level ?? 'staff';
    if (body.departmentId !== undefined || level !== 'staff') {
      await this.users.assertPlacement(tx, scope, {
        departmentId: body.departmentId ?? null,
        level,
      });
    }
  }

  private async assertEmployeeInvitable(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
  ): Promise<void> {
    const [employee] = await tx
      .select({
        id: employees.id,
        userId: employees.userId,
        status: employees.status,
        organizationId: employees.organizationId,
      })
      .from(employees)
      .where(and(eq(employees.tenantId, scope.tenantId), eq(employees.id, employeeId)))
      .limit(1);
    if (employee === undefined || employee.organizationId !== scope.organizationId) {
      throw new NotFoundException({ code: 'not_found', message: 'Employee not found' });
    }
    if (employee.status === 'exited') {
      throw new ConflictException({
        code: 'employee_status_invalid',
        message: 'This employee cannot be invited after they have exited',
      });
    }
    if (employee.userId !== null) {
      throw new ConflictException({
        code: 'user_already_linked',
        message: 'This employee already has a login; unlink it first',
      });
    }
  }

  private async writeEmployeeLink(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    employeeId: string,
    userId: string,
  ): Promise<void> {
    const [employee] = await tx
      .select()
      .from(employees)
      .where(and(eq(employees.tenantId, scope.tenantId), eq(employees.id, employeeId)))
      .for('update');
    if (employee === undefined || employee.status === 'exited' || employee.userId !== null) {
      return;
    }
    await updateVersioned(tx, employees, employee.id, employee.version, {
      userId,
      updatedAt: new Date(),
    });
    await this.audit.record(tx, {
      action: 'employee.user.linked',
      entityType: 'employees',
      entityId: employee.id,
      meta: { userId },
    });
  }

  private async displayNameOf(tx: DbTransaction, scope: TxScope, userId: string): Promise<string> {
    const user = await this.store.findById(tx, scope, userId);
    return user?.displayName?.trim() || user?.email?.trim() || 'A colleague';
  }

  private async notifyApprovers(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    row: InviteRequestRow,
    requestedGrants: ReadonlyMap<Permission, AccessScope>,
  ): Promise<void> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT DISTINCT u.id
        FROM app.users u
        JOIN app.user_entities ue
          ON ue.tenant_id = u.tenant_id AND ue.user_id = u.id
         AND ue.organization_id = ${scope.organizationId}
        JOIN app.idp_orgs io
          ON io.tenant_id = u.tenant_id AND io.id = u.idp_org_id
       WHERE u.tenant_id = ${scope.tenantId}
         AND u.status = 'active'
         AND u.hidden_reason IS NULL
         AND io.kind = 'staff'
       ORDER BY u.id`);
    const cache = this.roleCache.tableOn(tx);
    const deps = this.deps(tx, cache);
    const requesterName = await this.displayNameOf(tx, scope, actor.id);
    const personName = `${row.givenName} ${row.familyName}`.trim() || row.email;
    const linkPath = row.employeeId !== null ? `/people/${row.employeeId}` : '/settings/users';
    for (const { id } of rows) {
      if (id === actor.id) continue;
      const live = await liveGrantsOf(tx, deps, scope, id);
      if (!this.isEligibleApprover(live, row.roles as RoleKey[], requestedGrants)) continue;
      await this.notify.notifyUser(tx, {
        userId: id,
        title: `Invite approval needed: ${personName}`,
        body: `${requesterName} asked to invite ${personName} with permissions beyond their own.`,
        link: linkPath,
        email: {
          template: 'users.invite_approval_needed',
          vars: { personName, requesterName, linkPath },
        },
        dedupeKey: `users.invite_approval_needed:${row.id}`,
      });
    }
  }

  async request(
    scope: TxScope,
    actor: Actor,
    body: CreateInviteRequestBody,
  ): Promise<InviteRequestSubmitResponse> {
    const level: AccessLevel = body.level ?? 'staff';
    const plan = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const live = await this.liveCaller(tx, scope, actor);
        if (!live.grants.has('admin.users.invite')) throw forbidden('no_permission');
        await this.assertPlacement(tx, scope, body);
        if (body.employeeId !== undefined) {
          await this.assertEmployeeInvitable(tx, scope, body.employeeId);
        }
        const requested = await this.requestedGrants(tx, scope, body.roles, level);
        return { needsApproval: this.needsApproval(live, body.roles, requested) };
      },
      READ_ONLY,
    );

    if (plan.needsApproval) {
      const row = await withTx(this.db, scope, actor, async (tx) => {
        const live = await this.liveCaller(tx, scope, actor);
        if (!live.grants.has('admin.users.invite')) throw forbidden('no_permission');
        await this.assertPlacement(tx, scope, body);
        if (body.employeeId !== undefined) {
          await this.assertEmployeeInvitable(tx, scope, body.employeeId);
        }
        const requested = await this.requestedGrants(tx, scope, body.roles, level);
        if (!this.needsApproval(live, body.roles, requested)) {
          throw new ConflictException({
            code: 'approval_not_needed',
            message: 'Your role can send this invitation directly; try again.',
          });
        }
        const [inserted] = await tx
          .insert(userInviteRequests)
          .values({
            tenantId: scope.tenantId,
            employeeId: body.employeeId ?? null,
            email: body.email,
            givenName: body.givenName,
            familyName: body.familyName,
            roles: body.roles,
            departmentId: body.departmentId ?? null,
            level,
            status: 'pending_approval',
            requestedBy: actor.id,
          })
          .returning();
        if (inserted === undefined) throw new Error('user invite request: insert returned no row');
        await this.notifyApprovers(tx, scope, actor, inserted, requested);
        return inserted;
      });
      await this.notify.nudge();
      return {
        status: 'pending_approval',
        request: this.toDto(row, { canApprove: false, canCancel: true }),
      };
    }

    const inviteInput: InviteInput = {
      email: body.email,
      givenName: body.givenName,
      familyName: body.familyName,
      roles: body.roles,
    };
    const placement =
      body.departmentId !== undefined || (body.level !== undefined && body.level !== 'staff')
        ? { departmentId: body.departmentId ?? null, level }
        : null;
    const assertAccess = async (tx: DbTransaction): Promise<void> => {
      await assertLiveGrant(tx, this.deps(tx), scope, actor, 'admin.users.invite');
      const live = await assertLiveGrant(tx, this.deps(tx), scope, actor, 'admin.roles.write');
      const requested = await this.requestedGrants(tx, scope, body.roles, level);
      if (this.needsApproval(live, body.roles, requested)) {
        throw forbidden('no_permission');
      }
    };
    const invited: InvitedUser = await this.users.invite(
      scope,
      actor,
      inviteInput,
      placement,
      assertAccess,
    );
    if (body.employeeId !== undefined) {
      await withTx(this.db, scope, actor, (tx) =>
        this.writeEmployeeLink(tx, scope, actor, body.employeeId!, invited.userId),
      );
    }
    return {
      status: 'sent',
      user: {
        userId: invited.userId,
        zitadelUserId: invited.zitadelUserId,
        created: invited.created,
      },
    };
  }

  async approve(scope: TxScope, actor: Actor, id: string): Promise<InviteRequestDecisionResponse> {
    const claimed = await withTx(this.db, scope, actor, async (tx) => {
      const row = await this.findRow(tx, scope, id, true);
      if (row === null) throw inviteRequestNotFound();
      if (row.status !== 'pending_approval') throw notPending();
      const live = await this.liveCaller(tx, scope, actor);
      if (actor.id === row.requestedBy) {
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'You cannot approve your own invitation request',
          reason: 'no_permission',
        });
      }
      const requested = await this.requestedGrants(tx, scope, row.roles as RoleKey[], row.level);
      if (!this.isEligibleApprover(live, row.roles as RoleKey[], requested)) {
        throw forbidden('no_permission');
      }
      const now = new Date();
      const [updated] = await tx
        .update(userInviteRequests)
        .set({
          status: 'approved_sending',
          decidedBy: actor.id,
          decidedAt: now,
          rejectionReason: null,
          updatedAt: now,
        })
        .where(and(eq(userInviteRequests.tenantId, scope.tenantId), eq(userInviteRequests.id, id)))
        .returning();
      if (updated === undefined) throw inviteRequestNotFound();
      return updated;
    });

    const inviteInput: InviteInput = {
      email: claimed.email,
      givenName: claimed.givenName,
      familyName: claimed.familyName,
      roles: claimed.roles as RoleKey[],
    };
    const placement =
      claimed.departmentId !== null || claimed.level !== 'staff'
        ? {
            departmentId: claimed.departmentId,
            level: claimed.level,
          }
        : null;
    const assertAccess = async (tx: DbTransaction): Promise<void> => {
      const live = await this.liveCaller(tx, scope, actor);
      if (actor.id === claimed.requestedBy) throw forbidden('no_permission');
      const requested = await this.requestedGrants(
        tx,
        scope,
        claimed.roles as RoleKey[],
        claimed.level,
      );
      if (!this.isEligibleApprover(live, claimed.roles as RoleKey[], requested)) {
        throw forbidden('no_permission');
      }
    };
    let invited: InvitedUser;
    try {
      invited = await this.users.invite(scope, actor, inviteInput, placement, assertAccess);
    } catch (error) {
      await withTx(this.db, scope, actor, async (tx) => {
        await tx
          .update(userInviteRequests)
          .set({
            status: 'pending_approval',
            decidedBy: null,
            decidedAt: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(userInviteRequests.tenantId, scope.tenantId),
              eq(userInviteRequests.id, id),
              eq(userInviteRequests.status, 'approved_sending'),
            ),
          );
      });
      throw error;
    }

    const finished = await withTx(this.db, scope, actor, async (tx) => {
      const row = await this.findRow(tx, scope, id, true);
      if (row === null) throw inviteRequestNotFound();
      const now = new Date();
      const [updated] = await tx
        .update(userInviteRequests)
        .set({
          status: 'sent',
          resultingUserId: invited.userId,
          updatedAt: now,
        })
        .where(and(eq(userInviteRequests.tenantId, scope.tenantId), eq(userInviteRequests.id, id)))
        .returning();
      if (updated === undefined) throw inviteRequestNotFound();
      if (row.employeeId !== null) {
        await this.writeEmployeeLink(tx, scope, actor, row.employeeId, invited.userId);
      }
      const personName = `${row.givenName} ${row.familyName}`.trim() || row.email;
      const linkPath = row.employeeId !== null ? `/people/${row.employeeId}` : '/settings/users';
      const deciderName = await this.displayNameOf(tx, scope, actor.id);
      await this.notify.notifyUser(tx, {
        userId: row.requestedBy,
        title: `Invitation approved: ${personName}`,
        body: `${personName} was invited to Business OS.`,
        link: linkPath,
        email: {
          template: 'users.invite_approval_decided',
          vars: { personName, decision: 'approved', deciderName, linkPath },
        },
        dedupeKey: `users.invite_approval_decided:${row.id}`,
      });
      return updated;
    });
    await this.notify.nudge();
    return {
      status: 'sent',
      user: {
        userId: invited.userId,
        zitadelUserId: invited.zitadelUserId,
        created: invited.created,
      },
      request: this.toDto(finished, { canApprove: false, canCancel: false }),
    };
  }

  async reject(
    scope: TxScope,
    actor: Actor,
    id: string,
    body: InviteRequestRejectBody,
  ): Promise<InviteRequestDecisionResponse> {
    const reason = (body.reason ?? body.rejectionReason ?? '').trim() || null;
    const updated = await withTx(this.db, scope, actor, async (tx) => {
      const row = await this.findRow(tx, scope, id, true);
      if (row === null) throw inviteRequestNotFound();
      if (row.status !== 'pending_approval') throw notPending();
      const live = await this.liveCaller(tx, scope, actor);
      if (actor.id === row.requestedBy) {
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'You cannot reject your own invitation request',
          reason: 'no_permission',
        });
      }
      const requested = await this.requestedGrants(tx, scope, row.roles as RoleKey[], row.level);
      if (!this.isEligibleApprover(live, row.roles as RoleKey[], requested)) {
        throw forbidden('no_permission');
      }
      const now = new Date();
      const [written] = await tx
        .update(userInviteRequests)
        .set({
          status: 'rejected',
          decidedBy: actor.id,
          decidedAt: now,
          rejectionReason: reason,
          updatedAt: now,
        })
        .where(and(eq(userInviteRequests.tenantId, scope.tenantId), eq(userInviteRequests.id, id)))
        .returning();
      if (written === undefined) throw inviteRequestNotFound();
      const personName = `${row.givenName} ${row.familyName}`.trim() || row.email;
      const linkPath = row.employeeId !== null ? `/people/${row.employeeId}` : '/settings/users';
      const deciderName = await this.displayNameOf(tx, scope, actor.id);
      await this.notify.notifyUser(tx, {
        userId: row.requestedBy,
        title: `Invitation rejected: ${personName}`,
        body: reason ?? `${personName}'s invitation request was rejected.`,
        link: linkPath,
        email: {
          template: 'users.invite_approval_decided',
          vars: {
            personName,
            decision: 'rejected',
            deciderName,
            reason: reason ?? 'open the request for details',
            linkPath,
          },
        },
        dedupeKey: `users.invite_approval_decided:${row.id}`,
      });
      return written;
    });
    await this.notify.nudge();
    return {
      status: 'rejected',
      request: this.toDto(updated, { canApprove: false, canCancel: false }),
    };
  }

  async cancel(scope: TxScope, actor: Actor, id: string): Promise<InviteRequestDecisionResponse> {
    const updated = await withTx(this.db, scope, actor, async (tx) => {
      const row = await this.findRow(tx, scope, id, true);
      if (row === null) throw inviteRequestNotFound();
      if (row.status !== 'pending_approval') throw notPending();
      const live = await this.liveCaller(tx, scope, actor);
      const requester = actor.id === row.requestedBy;
      if (!requester) {
        const requested = await this.requestedGrants(tx, scope, row.roles as RoleKey[], row.level);
        if (!this.isEligibleApprover(live, row.roles as RoleKey[], requested)) {
          throw forbidden('no_permission');
        }
      }
      const now = new Date();
      const [written] = await tx
        .update(userInviteRequests)
        .set({
          status: 'cancelled',
          decidedBy: actor.id,
          decidedAt: now,
          updatedAt: now,
        })
        .where(and(eq(userInviteRequests.tenantId, scope.tenantId), eq(userInviteRequests.id, id)))
        .returning();
      if (written === undefined) throw inviteRequestNotFound();
      return written;
    });
    return {
      status: 'cancelled',
      request: this.toDto(updated, { canApprove: false, canCancel: false }),
    };
  }

  private async listInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    query: Partial<InviteRequestListQuery>,
  ): Promise<InviteRequestList> {
    const live = await this.liveCaller(tx, scope, actor);
    const conditions = [eq(userInviteRequests.tenantId, scope.tenantId)];
    if (query.employeeId !== undefined) {
      conditions.push(eq(userInviteRequests.employeeId, query.employeeId));
    }
    if (query.status !== undefined) {
      conditions.push(eq(userInviteRequests.status, query.status));
    }
    const rows = await tx
      .select()
      .from(userInviteRequests)
      .where(and(...conditions))
      .orderBy(desc(userInviteRequests.createdAt), desc(userInviteRequests.id))
      .limit(query.limit ?? 100);
    const cache = this.roleCache.tableOn(tx);
    const items: InviteRequestDto[] = [];
    for (const row of rows) {
      const requested = await this.requestedGrants(
        tx,
        scope,
        row.roles as RoleKey[],
        row.level,
        cache,
      );
      const requester = actor.id === row.requestedBy;
      const eligible = this.isEligibleApprover(live, row.roles as RoleKey[], requested);
      if (!requester && !eligible) continue;
      const pending = row.status === 'pending_approval';
      items.push(
        this.toDto(row, {
          canApprove: pending && !requester && eligible,
          canCancel: pending && (requester || eligible),
        }),
      );
    }
    return { items };
  }

  async list(
    scope: TxScope,
    actor: Actor,
    query: InviteRequestListQuery,
  ): Promise<InviteRequestList> {
    return withTx(this.db, scope, actor, (tx) => this.listInTx(tx, scope, actor, query), READ_ONLY);
  }
}
