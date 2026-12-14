// The small-team rule (F1-Q11 a). A step that needs a second person (an approver other than the requester, a
// checker other than the maker) cannot be done in a company where nobody else may do it. Then the Founder may do
// it alone, with a reason (`sole_eligible_reason_required`). This file answers the two questions that rule needs:
// who else could do the step right now, and whether the caller is the sole eligible person.
//
// "Could do it" means a present user whose mirror roles, narrowed by their membership in the acting entity, grant
// the permission in the role cache. Only the roles come from the database; the role -> permission table is the role
// cache's. Present (`isPresent`) is wider than the live check on one caller in `live-grants.ts`: a user locked out
// only after failed sign-ins cannot act this minute, but the lock ends by itself, so they still count and the
// Founder may not act alone in the meantime. Only an admin lock, a deactivation or an unfinished invitation makes
// someone absent.
import type { AccessScope, Permission, RoleKey } from '@bos/contracts';
import { type SQL, sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';
import type { UserRow } from '../users/users.store';
import type { LiveGrantTable } from './live-grants';

/** One user of the tenant as the rule sees them, with their mirror roles and their membership in the entity. */
export interface EligibilityCandidate {
  userId: string;
  status: UserRow['status'];
  /**
   * `users.lock_reason` (0125): null = not locked, 'failed_sign_ins' = a timed lock after too many failed sign-ins
   * (still present), 'admin' = locked by an administrator (absent). A locked user's status is 'inactive'; a
   * deactivated user is 'inactive' with no lock.
   */
  lockReason: string | null;
  /** Mirror roles (`app.user_roles`), not narrowed. */
  roles: readonly RoleKey[];
  /** The membership in `scope.organizationId`; null without one. `roleKeys` null = every mirror role. */
  membership: { roleKeys: readonly string[] | null } | null;
}

/** Reads the tenant's candidates in two queries; `sqlCandidateSource` is the real one. */
export interface EligibilityCandidateSource {
  candidates(q: DbTransaction, scope: TxScope): Promise<EligibilityCandidate[]>;
}

export interface SoleEligibleDeps {
  /** Defaults to `sqlCandidateSource`. */
  candidates?: EligibilityCandidateSource;
  /** The role -> permission table; `RoleCache` satisfies it. */
  grants: LiveGrantTable;
}

export interface OtherEligibleOptions {
  /** The caller and anyone else the step already involves (the requester, the maker). */
  excludeUserIds: readonly string[];
  /** A further rule on the effective roles, such as "not the requester's role"; absent = any roles. */
  roleOk?: (roles: readonly RoleKey[]) => boolean;
  /**
   * True: only members of `scope.organizationId` count, with their roles narrowed by that membership. False: the
   * step is tenant-wide, so membership is not required and the mirror roles count un-narrowed.
   */
  entityScoped: boolean;
  /**
   * X-C02. A record the step is about: a candidate counts only when every permission listed reaches it for them.
   * `all` reaches; `own` and `department` reach only when the candidate is one of `ownerUserIds` (a record with no
   * department and no assignee, as can.ts `inScope` treats it); any other scope does not. Absent: no record check.
   */
  reach?: { permissions: readonly Permission[]; ownerUserIds: readonly (string | null)[] };
}

async function rows<T extends Record<string, unknown>>(q: DbTransaction, query: SQL): Promise<T[]> {
  // Db and DbTransaction share execute(); the cast only picks one of the two identical signatures.
  const result = await (q as unknown as Db).execute<T>(query);
  return result.rows as T[];
}

/**
 * Whether the user counts as there for the rule: active and unlocked, or under only a failed-sign-in lock (which ends
 * by itself) on an account past its invitation. An admin lock, a deactivation (inactive, no lock) or an unfinished
 * invitation counts as absent. `sqlCandidateSource` filters with the same test in SQL.
 */
export function isPresent(c: Pick<EligibilityCandidate, 'status' | 'lockReason'>): boolean {
  if (c.lockReason === null) return c.status === 'active';
  return c.lockReason === 'failed_sign_ins' && c.status !== 'invited';
}

function reaches(scope: AccessScope | undefined, isOwner: boolean): boolean {
  if (scope === 'all') return true;
  if (scope === 'own' || scope === 'department') return isOwner;
  return false;
}

/**
 * The real source: the tenant's present users (`isPresent`) with their membership in the acting entity (one query),
 * and the tenant's role rows (a second query), joined here. The caller applies `isPresent` again.
 */
export const sqlCandidateSource: EligibilityCandidateSource = {
  async candidates(q, scope) {
    // One after another: both reads share the transaction's single connection.
    const users = await rows<{
      userId: string;
      status: UserRow['status'];
      lockReason: string | null;
      member: boolean;
      roleKeys: string[] | null;
    }>(
      q,
      sql`SELECT u.id AS "userId", u.status, u.lock_reason AS "lockReason",
                 (ue.user_id IS NOT NULL) AS member, ue.role_keys AS "roleKeys"
          FROM app.users u
          LEFT JOIN app.user_entities ue ON ue.tenant_id = u.tenant_id AND ue.user_id = u.id
            AND ue.organization_id = ${scope.organizationId}
          WHERE u.tenant_id = ${scope.tenantId}
            AND ((u.status = 'active' AND u.lock_reason IS NULL)
              OR (u.status <> 'invited' AND u.lock_reason = 'failed_sign_ins'))
          ORDER BY u.id`,
    );
    if (users.length === 0) return [];
    const roleRows = await rows<{ userId: string; role: RoleKey }>(
      q,
      sql`SELECT user_id AS "userId", role_key AS role FROM app.user_roles
          WHERE tenant_id = ${scope.tenantId}`,
    );
    const rolesByUser = new Map<string, RoleKey[]>();
    for (const r of roleRows) {
      const list = rolesByUser.get(r.userId);
      if (list === undefined) rolesByUser.set(r.userId, [r.role]);
      else list.push(r.role);
    }
    return users.map((u) => ({
      userId: u.userId,
      status: u.status,
      lockReason: u.lockReason,
      roles: rolesByUser.get(u.userId) ?? [],
      membership: u.member ? { roleKeys: u.roleKeys } : null,
    }));
  },
};

/**
 * The present users (`isPresent`) other than `excludeUserIds` who could do the step guarded by `permission` in
 * `scope`, sorted. A user under a failed-sign-in lock counts even though they cannot act until it ends.
 * Call it inside the step's transaction. Grants are read at the base (staff) level: a level only widens the scope of
 * a grant the role already has, never adds a permission. The role table is read once per distinct role set.
 */
export async function otherEligibleUsers(
  q: DbTransaction,
  deps: SoleEligibleDeps,
  scope: TxScope,
  permission: Permission,
  opts: OtherEligibleOptions,
): Promise<string[]> {
  const source = deps.candidates ?? sqlCandidateSource;
  const excluded = new Set(opts.excludeUserIds.map((id) => id.toLowerCase()));
  const candidates = await source.candidates(q, scope);
  const holds = new Map<string, ReadonlyMap<Permission, AccessScope>>();
  const owners = new Set(
    (opts.reach?.ownerUserIds ?? [])
      .filter((id): id is string => id !== null)
      .map((id) => id.toLowerCase()),
  );
  const out: string[] = [];
  for (const c of candidates) {
    if (excluded.has(c.userId.toLowerCase())) continue;
    if (!isPresent(c)) continue;
    let roles: readonly RoleKey[];
    if (opts.entityScoped) {
      if (c.membership === null) continue;
      const allowed = c.membership.roleKeys;
      roles = allowed === null ? c.roles : c.roles.filter((r) => allowed.includes(r));
    } else {
      roles = c.roles;
    }
    if (roles.length === 0) continue;
    if (opts.roleOk !== undefined && !opts.roleOk(roles)) continue;
    const key = [...roles].sort().join(',');
    let grants = holds.get(key);
    if (grants === undefined) {
      grants = await deps.grants.grantsFor(
        scope.tenantId,
        scope.organizationId,
        roles,
        'staff',
        q,
      );
      holds.set(key, grants);
    }
    let granted = grants.has(permission);
    if (granted && opts.reach !== undefined) {
      granted = opts.reach.permissions.every((p) =>
        reaches(grants.get(p), owners.has(c.userId.toLowerCase())),
      );
    }
    if (granted) out.push(c.userId);
  }
  return out.sort();
}

/**
 * True when the caller may use the small-team rule: they hold the Founder role and nobody else could do the step.
 * A non-Founder never qualifies, however small the team.
 */
export function isSoleEligible(
  principalRoles: readonly string[],
  others: readonly string[],
): boolean {
  return principalRoles.includes('founder') && others.length === 0;
}
