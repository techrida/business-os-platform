// Worker-safe access to employee documents (P7 H07, security correction of 12 December 2026): the ACTUAL active
// staff readers of one entity, resolved from the current user, membership and role rows inside the caller's
// transaction. The owner policy reauthorizes a redeemed download with it, and the daily expiry notice picks its
// recipients from it. No request principal is required, and nothing is cached between transactions: an inactive
// user, a missing membership or a revoked role grant fails closed on the next call.
import { userEntities, users as usersTable } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';

import { liveGrantsOf } from '../../platform/authz/live-grants';
import type { Principal } from '../../platform/authz/principal';
import { RoleCache } from '../../platform/authz/role-cache';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { SqlUsersStore } from '../../platform/users/users.store';

/** One user's live grants, read once per transaction and reused for every user in that transaction. */
type GrantTable = ReturnType<RoleCache['tableOn']>;

@Injectable()
export class EmployeeDocumentAccess {
  private readonly users: SqlUsersStore;

  constructor(
    @Inject(DB) db: Db,
    private readonly roleCache: RoleCache,
  ) {
    this.users = new SqlUsersStore(db);
  }

  /**
   * The actual principal of one staff user in `scope`, or null when the user row is missing or not `active`.
   * The grants are the live ones (`liveGrantsOf`): the user mirror's roles narrowed by the membership in the
   * acting entity, through the role table read on `tx`. A user with no membership there gets no roles and no
   * grants, so every permission check on the result fails closed.
   */
  async reader(tx: DbTransaction, scope: TxScope, userId: string): Promise<Principal | null> {
    return this.principalOf(tx, scope, userId, this.roleCache.tableOn(tx));
  }

  /**
   * Every actual active staff principal of `scope`'s entity. The role table is read once and reused for every
   * user, and the answer is never kept past `tx`. Callers filter by the permission they need (the expiry notice
   * keeps those holding `employee.document.write`); a user whose membership or roles are gone appears with no
   * grants, so it can never be notified as an authorized reader.
   */
  async readers(tx: DbTransaction, scope: TxScope): Promise<Principal[]> {
    const rows = await tx
      .select({ id: usersTable.id })
      .from(usersTable)
      .innerJoin(
        userEntities,
        and(
          eq(userEntities.tenantId, usersTable.tenantId),
          eq(userEntities.userId, usersTable.id),
          eq(userEntities.organizationId, scope.organizationId),
        ),
      )
      .where(and(eq(usersTable.tenantId, scope.tenantId), eq(usersTable.status, 'active')))
      .orderBy(asc(usersTable.id));
    const grants = this.roleCache.tableOn(tx);
    const readers: Principal[] = [];
    // One after another: the reads share the transaction's single connection.
    for (const row of rows) {
      const principal = await this.principalOf(tx, scope, row.id, grants);
      if (principal !== null) readers.push(principal);
    }
    return readers;
  }

  private async principalOf(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
    grants: GrantTable,
  ): Promise<Principal | null> {
    const user = await this.users.findById(tx, scope, userId);
    if (user === null) return null;
    const live = await liveGrantsOf(tx, { users: this.users, grants }, scope, userId);
    if (live.status !== 'active') return null;
    return {
      userId: user.id,
      zitadelUserId: user.zitadelUserId,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: user.idpOrgId,
      roles: live.roles,
      departmentId: live.departmentId,
      level: live.level,
      status: 'active',
      grants: live.grants,
    };
  }
}
