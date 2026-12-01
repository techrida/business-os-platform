import type { CustomerPortalRoleKey, PortalCompanyUser } from '@bos/contracts';
import { idempotencyKeys, idpOrgs, userRoles, users } from '@bos/db';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, PG_POOL, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { withTx } from '../../platform/db/tx';
import { canonicalSha256 } from '../../platform/hashing/canonical-json';
import { UsersStore } from '../../platform/users/users.store';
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
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly usersStore: UsersStore,
    private readonly audit: AuditService,
  ) {}

  async company(caller: PortalAccessCallerInfo, db = this.db): Promise<CompanyUsersSession> {
    const [org] = await db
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
    return new CompanyUsersSession(db, this.usersStore, this.audit, caller, org);
  }

  /**
   * Serialize changes for a company across API instances, without a transaction across ZITADEL calls.
   * Use the same checked-out connection for short DB transactions, and refuse rather than queue a contender.
   */
  async mutate<T>(
    caller: PortalAccessCallerInfo,
    fn: (session: CompanyUsersSession) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    const lock = `portal.company_users:${caller.principal.tenantId}:${caller.principal.partyId}`;
    let acquired = false;
    let discard = false;
    try {
      const result = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired',
        [lock],
      );
      acquired = result.rows[0]?.acquired === true;
      if (!acquired)
        throw new ConflictException('Another company user change is in progress; retry');
      return await fn(await this.company(caller, drizzle({ client })));
    } finally {
      if (acquired) {
        try {
          const result = await client.query<{ released: boolean }>(
            'SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS released',
            [lock],
          );
          discard = result.rows[0]?.released !== true;
        } catch {
          discard = true;
        }
      }
      client.release(discard);
    }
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
    return withTx(this.db, scope, actor, (tx) =>
      withIdempotency(tx, { command: COMMAND, key, body }, async (q) => {
        const existing = await this.usersStore.findByZitadelId(q, input.zitadelUserId, true);
        if (existing && existing.idpOrgId !== this.org.idpOrgId) throw companyUserNotFound();
        const id =
          existing?.id ??
          (await this.usersStore.insertUser(q, scope, { ...input, idpOrgId: this.org.idpOrgId }));
        await this.usersStore.replaceRoles(q, scope, id, [input.role]);
        await this.usersStore.bumpAuthzVersion(q, scope);
        await this.steps(q, id, input.steps);
        return { status: 201, response: await this.dto(q, id) };
      }),
    );
  }

  async finishUpdate(
    user: CompanyUser,
    role: CustomerPortalRoleKey,
    status: MirroredStatus,
    steps: PortalAccessStep[],
  ): Promise<PortalCompanyUser> {
    const { scope, actor } = this.caller;
    return withTx(this.db, scope, actor, async (q) => {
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
