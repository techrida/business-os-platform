// The one enforcement point for every authenticated route: it completes the request context, builds
// the caller's `Principal` and applies the route's `@Can` / `@AnyAuthenticated` marker. Serves the
// NFRs "authorization is deny-by-default" and "< 5 ms per decision" (P1 plan §1, k-authz; §6.2;
// findings 3 and 4): a route with no marker is refused, and a warm request makes one indexed read
// (the tenant's `authz_versions` row, so a removed grant is refused on the next request, U20a2-Q10).
import {
  type AccessLevel,
  type OrgKind,
  type Permission,
  ROLE_KEYS,
  type RoleKey,
} from '@bos/contracts';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import type { Observable } from 'rxjs';

import type { AuthIdentity, AuthenticatedRequest } from '../auth/claims';
import { ApiClientDirectory, type MachineClient } from '../authz/api-client-directory';
import { can } from '../authz/can';
import { ANY_AUTHENTICATED_KEY, CAN_KEY, PUBLIC_API_KEY } from '../authz/decorators';
import type { DenyReason, Principal } from '../authz/principal';
import { RoleCache } from '../authz/role-cache';
import { type EntityMembership, type ResolvedUser, UserDirectory } from '../authz/user-directory';
import { runWithTenantScope } from '../db/tenant-scope';
import { requestTx } from '../db/tx';
import { CLOCK, type Clock, IdpOrgResolver, type ResolvedIdpOrg } from './idp-org-resolver';
import { bindIdentity, bindPrincipal } from './request-context';

// Fixed text: it names no org, tenant or role, so the caller learns nothing about where it landed.
const NO_ROLE = 'No project role has been granted';

/** The request header naming the acting legal entity (ADR 0027 §4). Express lowercases header names. */
export const ENTITY_HEADER = 'x-entity-id';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * How long a `UserDirectory.resolve()` answer is reused. A deactivated user can act for at most
 * this long on one api instance; the role list itself comes from the token, so it is never stale.
 */
export const USER_CACHE_TTL_MS = 60_000;

/** Upper bound on cached users per instance, so a flood of distinct tokens cannot grow memory. */
export const USER_CACHE_MAX = 10_000;

interface UserCacheEntry {
  user: ResolvedUser;
  expiresAt: number;
  /** The role cache epoch the user was read under; a different epoch means access was changed since. */
  epoch: string;
}

const KNOWN_ROLES: ReadonlySet<string> = new Set(ROLE_KEYS);

/**
 * Which kind of org each role belongs to. A role counts only in an org of its own kind: a ZITADEL
 * admin who grants `founder` inside a customer org must not turn a customer into staff. The route
 * sweep (test/e2e/route-sweep.e2e.test.ts) found that without this, such a token passed every
 * `@Can` route, because RoleCache falls back to the staff defaults for an org with no rows.
 */
const ROLE_ORG_KIND: Readonly<Record<RoleKey, OrgKind>> = {
  founder: 'staff',
  management: 'staff',
  finance: 'staff',
  accountant: 'staff',
  sales: 'staff',
  marketing: 'staff',
  customer_user: 'customer',
  // D-P5-13: the customer's own administrator is a customer-org role like customer_user.
  customer_admin: 'customer',
  vendor_user: 'vendor',
  pmo: 'staff',
  operations_head: 'staff',
  procurement: 'staff',
  warehouse: 'staff',
  operations_officer: 'staff',
  // P7 (H01): HR is a staff role.
  hr: 'staff',
};

/**
 * The roles the token grants in the caller's own org, and nothing else (finding 4). There is
 * deliberately no fallback to `auth.roles`, the union across every org: a token without
 * `rolesByOrg` simply has no roles here. Roles of another org kind are dropped too (ROLE_ORG_KIND).
 */
function rolesInOrg(auth: AuthIdentity, orgKind: OrgKind): readonly RoleKey[] {
  const listed: unknown = auth.rolesByOrg?.[auth.zitadelOrgId];
  // `Array.isArray` guards against a plain-object lookup such as `['constructor']`.
  if (!Array.isArray(listed)) return Object.freeze([]);
  const roles = listed.filter(
    (role: unknown): role is RoleKey =>
      typeof role === 'string' &&
      KNOWN_ROLES.has(role) &&
      ROLE_ORG_KIND[role as RoleKey] === orgKind,
  );
  return Object.freeze([...new Set(roles)]);
}

/** Same body shape `AuthzService.assert()` throws, so every 403 reads alike to the workspace. */
const forbidden = (reason: DenyReason): ForbiddenException =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });

/** CR-02: a staff caller with no effective role. Fixed text, so it reveals nothing (see NO_ROLE). */
const noRole = (): ForbiddenException =>
  new ForbiddenException({ code: 'forbidden', message: NO_ROLE, reason: 'no_permission' });

/**
 * The `X-Entity-Id` header, lowercased, or undefined when absent. Anything that is not exactly one
 * uuid (a repeated header, an empty value, a typo) is the caller's mistake: 400 `invalid_entity`.
 */
function requestedEntity(req: AuthenticatedRequest): string | undefined {
  const raw: unknown = req.headers[ENTITY_HEADER];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !UUID.test(raw)) {
    throw new BadRequestException({
      code: 'bad_request',
      message: 'Bad request',
      reason: 'invalid_entity',
    });
  }
  return raw.toLowerCase();
}

/**
 * ADR 0027 §4 step 5: the entity the request acts for, and the staff membership that allows it.
 * An unknown entity and one the caller may not use are refused alike, so entities cannot be
 * enumerated.
 */
function actingEntity(
  idp: ResolvedIdpOrg,
  user: ResolvedUser,
  requested: string | undefined,
): { entityId: string; membership: EntityMembership | null } {
  if (idp.kind === 'staff') {
    const { memberships } = user;
    const membership =
      requested === undefined
        ? (memberships.find((m) => m.isDefault) ??
          (memberships.length === 1 ? memberships[0] : undefined))
        : memberships.find((m) => m.organizationId.toLowerCase() === requested);
    if (membership === undefined) throw forbidden('entity_not_permitted');
    return { entityId: membership.organizationId, membership };
  }
  // Portal users have no membership: they may name any entity of their tenant.
  const wanted = requested ?? idp.defaultEntityId?.toLowerCase();
  const entityId = idp.entityIds.find((id) => id.toLowerCase() === wanted);
  if (entityId === undefined) throw forbidden('entity_not_permitted');
  return { entityId, membership: null };
}

/**
 * ADR 0027 §3: effective roles = token roles ∩ the membership's `roleKeys` (null: all token roles).
 * BOS can only narrow, never widen. Portal callers have no membership and keep their token roles.
 */
function effectiveRoles(
  tokenRoles: readonly RoleKey[],
  membership: EntityMembership | null,
): readonly RoleKey[] {
  const allowed = membership?.roleKeys;
  if (allowed === null || allowed === undefined) return tokenRoles;
  return Object.freeze(tokenRoles.filter((role) => allowed.includes(role)));
}

/**
 * Completes the request context and enforces the route-level permission (ADR 0027 §4), in this
 * order: resolve the IdP org (cached 60 s) → token roles of that org's kind → the tenant's role
 * view from RoleCache (its `authz_versions` row read every request) → UserDirectory.resolve (cached
 * 60 s while that view's epoch is unchanged) → the row must belong to that tenant and IdP org (R26)
 * → the acting entity from `X-Entity-Id` or the default → effective roles → grants from the view →
 * bindIdentity and bindPrincipal → `@Can` / `@AnyAuthenticated` / deny.
 *
 * Why an interceptor and not a second APP_GUARD (finding 3): Nest runs all guards before any
 * interceptor, so this always sees `req.auth` after AuthGuard whatever order modules are imported
 * in, while two APP_GUARDs would run in registration order, which is easy to break. Interceptors
 * also run before pipes, so a caller without the permission gets 403 before body validation and
 * before a handler could answer 404 (which would leak whether a record exists).
 *
 * Public routes have no `req.auth`, so they pass through untouched and `ctx()` throws there by design.
 *
 * Staff principals must hold at least one project role (CR-02). Belonging to the staff org is not
 * enough on its own: if ZITADEL self-registration is on, anyone could join that org. Customer and
 * vendor principals are scoped to their own org and keep working without a role. The check counts
 * the roles of the caller's own org only (`rolesInOrg`), the same list the principal carries.
 *
 * A staff token whose user is an API client takes the machine path instead (X-S08): its api_clients row, @PublicApi
 * routes only, its request limits.
 */
@Injectable()
export class TenancyInterceptor implements NestInterceptor {
  /** Insertion-ordered, so the first key is the oldest entry when the cap is reached. */
  private readonly users = new Map<string, UserCacheEntry>();
  /** The API client of each tenant and ZITADEL user (null: none), under the same TTL, cap and epoch as `users`. */
  private readonly machines = new Map<
    string,
    { client: MachineClient | null; expiresAt: number; epoch: string }
  >();

  constructor(
    private readonly idpOrgs: IdpOrgResolver,
    private readonly reflector: Reflector,
    private readonly directory: UserDirectory,
    private readonly roleCache: RoleCache,
    @Inject(CLOCK) private readonly now: Clock,
    @Optional()
    @Inject(ApiClientDirectory)
    private readonly apiClients: ApiClientDirectory | null = null,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const auth = req.auth;
    if (!auth) {
      return next.handle();
    }

    const idp = await this.idpOrgs.resolve(auth.zitadelOrgId);
    const tokenRoles = rolesInOrg(auth, idp.kind);
    // One `authz_versions` read per request (U20a2-Q10): the grants below and the user and API client caches'
    // epoch all come from this confirmed view, so a removed grant, role, level or client is refused on the next
    // request. The reads run before bindIdentity, so their bare statements get the tenant from this scope.
    const access = await runWithTenantScope(idp.tenantId, () =>
      this.roleCache.current(idp.tenantId),
    );
    if (idp.kind === 'staff' && this.apiClients !== null) {
      const client = await this.machineClientOf(auth.userId, idp, access.epoch);
      if (client !== null) return this.interceptMachine(context, next, req, auth, idp, client);
    }
    // A staff token with no role is refused here, before any user lookup (CR-02). An API client was handled above.
    if (idp.kind === 'staff' && tokenRoles.length === 0) throw noRole();
    const requested = requestedEntity(req);

    const user = await runWithTenantScope(idp.tenantId, () =>
      this.resolveUser(auth.userId, idp.tenantId, idp.idpOrgId, access.epoch),
    );
    // The directory finds the row by ZITADEL id alone, and a cached answer is keyed by tenant only,
    // so the row may live in another tenant or IdP org than the token resolved to. Acting as that
    // row here would cross the boundary, so refuse before any principal exists (review R26).
    if (user.tenantId !== idp.tenantId || user.idpOrgId !== idp.idpOrgId) {
      throw forbidden('no_permission');
    }

    const { entityId, membership } = actingEntity(idp, user, requested);
    const roles = effectiveRoles(tokenRoles, membership);
    if (idp.kind === 'staff' && roles.length === 0) throw noRole();
    const departmentId = membership?.departmentId ?? null;
    // Portal callers have no membership, so no level: they are staff for every level rule.
    const level: AccessLevel = membership?.level ?? 'staff';

    // A level widens a grant to the member's department; with no department there is nothing to widen
    // to, so the grants are the staff ones (the same rule as Check a person in Access Settings).
    const grants = access.grantsFor(roles, departmentId === null ? 'staff' : level);
    // `ctx().roles` carries the same effective list as the principal, so `/v1/me` cannot show a
    // role granted in another org, or one the membership narrowed away.
    bindIdentity({
      tenantId: idp.tenantId,
      organizationId: entityId,
      orgKind: idp.kind,
      partyId: idp.partyId,
      idpOrgId: idp.idpOrgId,
      userId: auth.userId,
      roles,
      departmentId,
      tokenExp: auth.tokenExp,
    });
    const principal: Principal = {
      userId: user.userId,
      zitadelUserId: auth.userId,
      tenantId: idp.tenantId,
      organizationId: entityId,
      orgKind: idp.kind,
      partyId: idp.partyId,
      idpOrgId: idp.idpOrgId,
      roles,
      departmentId,
      level,
      status: user.status,
      grants,
    };
    bindPrincipal(principal);

    this.enforce(context, principal);
    if (idp.kind === 'staff' && this.directory.recordActivity) {
      const { scope, actor } = requestTx();
      this.directory.recordActivity(scope, actor);
    }
    return next.handle();
  }

  /**
   * The route-level decision. `@Can` wins over `@AnyAuthenticated` at either level, so a method
   * `@Can` under a class `@AnyAuthenticated` (or the reverse) always gets the stricter check.
   */
  private enforce(context: ExecutionContext, principal: Principal): void {
    const targets = [context.getHandler(), context.getClass()];

    const action = this.reflector.getAllAndOverride<Permission | undefined>(CAN_KEY, targets);
    if (action !== undefined) {
      const decision = can(principal, action);
      if (!decision.allowed) throw forbidden(decision.reason);
      return;
    }

    const anyAuthenticated = this.reflector.getAllAndOverride<boolean | undefined>(
      ANY_AUTHENTICATED_KEY,
      targets,
    );
    if (anyAuthenticated === true) {
      // The same status rule as `can()`: only `active` acts; `invited` has not finished sign-up.
      if (principal.status !== 'active') throw forbidden('inactive_user');
      return;
    }

    // Deny by default: a protected route nobody marked is a bug, and refusing it is the safe side.
    throw forbidden('no_permission');
  }

  /**
   * The API client of this staff token's user, reused like `resolveUser`'s answer: 60 s per tenant and ZITADEL user
   * while the role cache epoch is unchanged. Revoke, expiry and create bump that epoch, so every instance asks again
   * on the next request. A "no client" answer is cached too.
   */
  private async machineClientOf(
    zitadelUserId: string,
    idp: ResolvedIdpOrg,
    epoch: string,
  ): Promise<MachineClient | null> {
    const key = `${idp.tenantId}:${zitadelUserId}`;
    const cached = this.machines.get(key);
    if (cached !== undefined && cached.expiresAt > this.now() && cached.epoch === epoch) {
      return cached.client;
    }
    // The lookup filters on the tenant only; the company just opens the tenant's transaction.
    const scope = {
      tenantId: idp.tenantId,
      organizationId: idp.defaultEntityId ?? idp.entityIds[0] ?? '',
    };
    if (scope.organizationId === '') return null;
    const client = await this.apiClients!.findByZitadelUserId(scope, zitadelUserId);

    this.machines.delete(key);
    if (this.machines.size >= USER_CACHE_MAX) {
      const oldest = this.machines.keys().next();
      if (oldest.done !== true) this.machines.delete(oldest.value);
    }
    this.machines.set(key, { client, expiresAt: this.now() + USER_CACHE_TTL_MS, epoch });
    return client;
  }

  /**
   * The machine path: what an API client may do comes from its row, never from roles or memberships. It acts in its
   * own company only, on @PublicApi routes only, within its request limits.
   */
  private async interceptMachine(
    context: ExecutionContext,
    next: CallHandler,
    req: AuthenticatedRequest,
    auth: AuthIdentity,
    idp: ResolvedIdpOrg,
    client: MachineClient,
  ): Promise<Observable<unknown>> {
    if (
      client.status !== 'active' ||
      (client.expiresAt !== null && client.expiresAt.getTime() <= this.now())
    ) {
      throw forbidden('inactive_user');
    }
    const requested = requestedEntity(req);
    if (requested !== undefined && requested !== client.organizationId.toLowerCase()) {
      throw forbidden('entity_not_permitted');
    }
    const limit = await this.apiClients!.hit(idp.tenantId, client);
    if (!limit.allowed) {
      context
        .switchToHttp()
        .getResponse<Response>()
        .setHeader('Retry-After', String(limit.retryAfter));
      throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
    }
    bindIdentity({
      tenantId: idp.tenantId,
      organizationId: client.organizationId,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: idp.idpOrgId,
      userId: auth.userId,
      roles: [],
      departmentId: null,
      tokenExp: auth.tokenExp,
    });
    const principal: Principal = {
      userId: client.userId,
      zitadelUserId: auth.userId,
      tenantId: idp.tenantId,
      organizationId: client.organizationId,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: idp.idpOrgId,
      roles: [],
      departmentId: null,
      level: 'staff',
      status: 'active',
      grants: new Map(),
      machine: {
        apiClientId: client.id,
        permissionKeys: client.permissionKeys as readonly Permission[],
      },
    };
    bindPrincipal(principal);
    this.enforceMachine(context, principal);
    this.apiClients!.recordUse(
      { tenantId: idp.tenantId, organizationId: client.organizationId },
      client.id,
    );
    return next.handle();
  }

  /** A machine may call only a route marked @PublicApi() that also names its permission with @Can. */
  private enforceMachine(context: ExecutionContext, principal: Principal): void {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean | undefined>(PUBLIC_API_KEY, targets) !== true) {
      throw forbidden('no_permission');
    }
    const action = this.reflector.getAllAndOverride<Permission | undefined>(CAN_KEY, targets);
    if (action === undefined) throw forbidden('no_permission');
    const decision = can(principal, action);
    if (!decision.allowed) throw forbidden(decision.reason);
  }

  /**
   * `UserDirectory.resolve()`, reused for 60 s per tenant and ZITADEL user while the role cache
   * `epoch` is unchanged. Only answers are cached; a failed lookup is retried on the next request.
   */
  private async resolveUser(
    zitadelUserId: string,
    tenantId: string,
    idpOrgId: string,
    epoch: string,
  ): Promise<ResolvedUser> {
    const key = `${tenantId}:${zitadelUserId}`;
    const cached = this.users.get(key);
    if (cached !== undefined && cached.expiresAt > this.now() && cached.epoch === epoch) {
      return cached.user;
    }

    const user = await this.directory.resolve({ zitadelUserId, tenantId, idpOrgId });

    this.users.delete(key);
    if (this.users.size >= USER_CACHE_MAX) {
      const oldest = this.users.keys().next();
      if (oldest.done !== true) this.users.delete(oldest.value);
    }
    // Expiry counts from when the lookup finished, as in IdpOrgResolver.
    this.users.set(key, { user, expiresAt: this.now() + USER_CACHE_TTL_MS, epoch });
    return user;
  }
}
