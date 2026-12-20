// Test support for the PM integration suites (not shipped: the Dockerfile deletes pm.fixture.js). Seeds a project
// the way 0224/0225 accept one (packages/db/src/projects.test.ts), builds principals from the default role grants,
// and boots a Nest app whose caller is a mutable test state. The pools and the db come from the suite
// (createTestDatabase), so nothing here imports vitest or the db testing entry.
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_PM_STATES,
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createParty, createStaffUser, createTenantWithEntity, type FixturePool } from '@bos/db';
import type { DynamicModule, INestApplication, Provider, Type } from '@nestjs/common';
import { ForbiddenException, Module } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { type SQL, sql } from 'drizzle-orm';

import { configureApp } from '../../../app.setup';
import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../../platform/authz/decorators';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { type Actor, systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { ErrorBodyFilter } from '../../../platform/tenancy/error-body.filter';
import { PmCaller } from '../pm.caller';

export type PmStateGroup = (typeof DEFAULT_PM_STATES)[number]['group'];

/** A tenant's default entity, with the IdP org its staff users belong to. */
export interface PmSeedScope extends TxScope {
  idpOrgId: string;
}

export interface PmSeededProject {
  scope: PmSeedScope;
  projectId: string;
  /** `projects.project_manager_user_id`, also a team member. */
  pmUserId: string;
  /** Two team members who are not the PM. */
  memberUserIds: [string, string];
  /** A staff user of the same entity who is not on the team. */
  outsiderUserId: string;
  /** The project's own sales order (draft, NPR 1,130) of `customerPartyId`. */
  salesOrderId: string;
  /** Its billing schedule lines, `milestone` trigger, 565 each: seq 1 and 2. */
  scheduleLineSeqs: [number, number];
  /** Another customer's draft order in the same entity, with schedule line seq 1. */
  otherSalesOrderId: string;
  customerPartyId: string;
  /** The five DEFAULT_PM_STATES by group; `unstarted` (Todo) is the default. */
  states: Record<PmStateGroup, string>;
}

const FIXTURE_ACTOR = (): Actor => systemActor('pm-fixture');

async function rowId(tx: DbTransaction, query: SQL): Promise<string> {
  const result = await tx.execute<{ id: string }>(query);
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('pm fixture: the insert returned no id');
  return id;
}

/** A new tenant with its default legal entity. */
export async function seedPmTenant(appPool: FixturePool): Promise<PmSeedScope> {
  const t = await createTenantWithEntity(appPool);
  return { tenantId: t.tenantId, organizationId: t.organizationId, idpOrgId: t.idpOrgId };
}

/** A staff user of the scope's entity (no team row). */
export async function seedPmStaffUser(appPool: FixturePool, scope: PmSeedScope): Promise<string> {
  return (await createStaffUser(appPool, scope)).userId;
}

/** A customer party and its customer row, as projects.test.ts `insertCustomer` makes them. */
async function seedCustomer(appPool: FixturePool, db: Db, scope: PmSeedScope): Promise<string> {
  const { partyId } = await createParty(appPool, { tenantId: scope.tenantId, kind: 'customer' });
  await withTx(db, scope, FIXTURE_ACTOR(), async (tx) => {
    await tx.execute(sql`INSERT INTO app.customers (id, tenant_id)
      VALUES (${partyId}::uuid, ${scope.tenantId}::uuid)`);
    await tx.execute(sql`UPDATE app.parties
      SET legal_name = 'Acme Pvt. Ltd.', address_line = 'Durbar Marg 1', address_city = 'Kathmandu'
      WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${partyId}::uuid`);
  });
  return partyId;
}

/**
 * A draft NPR order of 1,130 (projects.test.ts `insertSalesOrder`) and its schedule lines. The lines must sum to the
 * order total at commit (billing_schedule_lines_sum, deferred), so they go in with the order in one transaction.
 */
async function seedSalesOrder(
  db: Db,
  scope: PmSeedScope,
  customerPartyId: string,
  lineAmounts: readonly number[],
): Promise<string> {
  return withTx(db, scope, FIXTURE_ACTOR(), async (tx) => {
    const { tenantId, organizationId } = scope;
    const opportunityId = await rowId(
      tx,
      sql`INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${`DEAL-${randomUUID().slice(0, 8)}`},
            'Acme website', ${customerPartyId}::uuid) RETURNING id`,
    );
    const quotationId = await rowId(
      tx,
      sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${`QT-${randomUUID().slice(0, 8)}`},
            ${customerPartyId}::uuid, ${opportunityId}::uuid) RETURNING id`,
    );
    const versionId = await rowId(
      tx,
      sql`INSERT INTO app.quotation_versions
            (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${quotationId}::uuid, 1, 'NPR',
            '2026-11-09', '2026-12-09') RETURNING id`,
    );
    const salesOrderId = await rowId(
      tx,
      sql`INSERT INTO app.sales_orders
            (tenant_id, organization_id, customer_party_id, quotation_id, quotation_version_id, currency,
             subtotal, discount_amount, taxable_amount, tax_amount, total, fx_rate, amount_npr, credit_days)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${customerPartyId}::uuid, ${quotationId}::uuid,
            ${versionId}::uuid, 'NPR', 1000, 0, 1000, 130, 1130, 1, 1130, 30) RETURNING id`,
    );
    for (const [index, amount] of lineAmounts.entries()) {
      await tx.execute(sql`INSERT INTO app.billing_schedule_lines
            (tenant_id, organization_id, sales_order_id, seq, label, "trigger", amount, amount_npr)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${salesOrderId}::uuid, ${index + 1},
            ${`Milestone ${index + 1}`}, 'milestone', ${amount}, ${amount})`);
    }
    return salesOrderId;
  });
}

/**
 * A manual project with its customer's order, the five default states, the PM and two members on the team, and an
 * outsider. Pass `scope` to seed a second project in the same tenant and entity (each call makes its own customer,
 * users and orders).
 */
export async function seedPmProject(
  appPool: FixturePool,
  db: Db,
  options: { scope?: PmSeedScope; name?: string } = {},
): Promise<PmSeededProject> {
  const scope = options.scope ?? (await seedPmTenant(appPool));
  const customerPartyId = await seedCustomer(appPool, db, scope);
  const otherCustomerPartyId = await seedCustomer(appPool, db, scope);
  const pmUserId = await seedPmStaffUser(appPool, scope);
  const memberUserIds: [string, string] = [
    await seedPmStaffUser(appPool, scope),
    await seedPmStaffUser(appPool, scope),
  ];
  const outsiderUserId = await seedPmStaffUser(appPool, scope);
  const salesOrderId = await seedSalesOrder(db, scope, customerPartyId, [565, 565]);
  const otherSalesOrderId = await seedSalesOrder(db, scope, otherCustomerPartyId, [1130]);

  const { projectId, states } = await withTx(db, scope, FIXTURE_ACTOR(), async (tx) => {
    const { tenantId, organizationId } = scope;
    const id = await rowId(
      tx,
      sql`INSERT INTO app.projects
            (tenant_id, organization_id, code, name, origin, type, customer_party_id, sales_order_id,
             project_manager_user_id, manual_reason)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${`PRJ-${randomUUID().slice(0, 8)}`},
            ${options.name ?? 'Website rebuild'}, 'manual', 'software', ${customerPartyId}::uuid,
            ${salesOrderId}::uuid, ${pmUserId}::uuid, 'No handover yet') RETURNING id`,
    );
    const team: [string, string][] = [
      [pmUserId, 'Project Manager'],
      [memberUserIds[0], 'Engineer'],
      [memberUserIds[1], 'Designer'],
    ];
    for (const [userId, role] of team) {
      await tx.execute(sql`INSERT INTO app.project_team_members
            (tenant_id, organization_id, project_id, user_id, project_role)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${id}::uuid, ${userId}::uuid, ${role})`);
    }
    // Tests only: production never seeds states (P5-U3 does at handover acceptance).
    const stateIds = {} as Record<PmStateGroup, string>;
    for (const [index, state] of DEFAULT_PM_STATES.entries()) {
      stateIds[state.group] = await rowId(
        tx,
        sql`INSERT INTO app.pm_states
              (tenant_id, organization_id, project_id, name, "group", color, sequence, is_default)
            VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${id}::uuid, ${state.name}, ${state.group},
              ${state.color}, ${(index + 1) * 65535}, ${state.group === 'unstarted'}) RETURNING id`,
      );
    }
    return { projectId: id, states: stateIds };
  });

  return {
    scope,
    projectId,
    pmUserId,
    memberUserIds,
    outsiderUserId,
    salesOrderId,
    scheduleLineSeqs: [1, 2],
    otherSalesOrderId,
    customerPartyId,
    states,
  };
}

/** A staff principal holding exactly `grants`. */
export function pmPrincipalWithGrants(
  grants: Iterable<readonly [Permission, Scope]>,
  who: { scope: PmSeedScope; userId: string; roles?: readonly RoleKey[] },
): Principal {
  return {
    userId: who.userId,
    zitadelUserId: `test-sub-${who.userId}`,
    tenantId: who.scope.tenantId,
    organizationId: who.scope.organizationId,
    idpOrgId: who.scope.idpOrgId,
    orgKind: 'staff',
    partyId: null,
    status: 'active',
    roles: who.roles ?? [],
    departmentId: null,
    grants: new Map(grants),
  };
}

/** A staff principal with the default grants of `role` (DEFAULT_ROLE_PERMISSIONS). */
export function pmPrincipal(role: RoleKey, who: { scope: PmSeedScope; userId: string }): Principal {
  return pmPrincipalWithGrants(
    Object.entries(DEFAULT_ROLE_PERMISSIONS[role]) as [Permission, Scope][],
    { ...who, roles: [role] },
  );
}

/** Who the fake PmCaller answers as. Mutate `principal` (and `scope`) between requests to switch callers. */
export interface PmCallerState {
  scope: TxScope;
  principal: Principal;
}

export function pmCallerState(principal: Principal): PmCallerState {
  return {
    scope: { tenantId: principal.tenantId, organizationId: principal.organizationId },
    principal,
  };
}

/** Switches the caller to `principal`, its scope included. */
export function actAs(state: PmCallerState, principal: Principal): void {
  state.scope = { tenantId: principal.tenantId, organizationId: principal.organizationId };
  state.principal = principal;
}

/** A PmCaller that reads `state` on every call. */
export function fakePmCaller(state: PmCallerState): PmCaller {
  return {
    tx: () => ({
      scope: state.scope,
      actor: { kind: 'user', id: state.principal.userId, correlationId: `test:${randomUUID()}` },
    }),
    principal: () => state.principal,
  };
}

@Module({})
class PmTestGlobalsModule {}

export interface PmTestApp {
  app: INestApplication;
  moduleRef: TestingModule;
  baseUrl: string;
  close(): Promise<void>;
}

/**
 * A listening Nest app with the production setup (configureApp, ErrorBodyFilter). DB, AuditService and PmCaller (the
 * fake over `callerState`) are global here, so modules passed in `imports` see them too; PmCaller is also overridden
 * wherever a sub-module provides its own. `globalProviders` adds more tokens every module can see. The route policy
 * (@Can, enforced by TenancyInterceptor in the real app) runs only with `routePolicy`; otherwise assert route metadata
 * with Reflector.
 */
export async function buildPmTestApp(options: {
  db: Db;
  callerState: PmCallerState;
  imports?: (Type | DynamicModule)[];
  controllers?: Type[];
  providers?: Provider[];
  globalProviders?: Provider[];
  /** Enforce @Can / @AnyAuthenticated on every request with TenancyInterceptor's route-level decision. */
  routePolicy?: boolean;
}): Promise<PmTestApp> {
  const caller = fakePmCaller(options.callerState);
  const globalProviders: Provider[] = [
    { provide: DB, useValue: options.db },
    AuditService,
    { provide: PmCaller, useValue: caller },
    ...(options.globalProviders ?? []),
  ];
  const globals: DynamicModule = {
    module: PmTestGlobalsModule,
    global: true,
    providers: globalProviders,
    exports: globalProviders,
  };
  const moduleRef = await Test.createTestingModule({
    imports: [globals, ...(options.imports ?? [])],
    controllers: options.controllers ?? [],
    providers: options.providers ?? [],
  })
    .overrideProvider(PmCaller)
    .useValue(caller)
    .compile();

  const app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  if (options.routePolicy) {
    const reflector = app.get(Reflector);
    const forbidden = (reason: string) =>
      new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });
    app.useGlobalGuards({
      canActivate: (context) => {
        const targets = [context.getHandler(), context.getClass()];
        const principal = options.callerState.principal;
        const action = reflector.getAllAndOverride<Permission | undefined>(CAN_KEY, targets);
        if (action !== undefined) {
          const decision = can(principal, action);
          if (!decision.allowed) throw forbidden(decision.reason);
          return true;
        }
        if (reflector.getAllAndOverride<boolean | undefined>(ANY_AUTHENTICATED_KEY, targets)) {
          if (principal.status !== 'active') throw forbidden('inactive_user');
          return true;
        }
        throw forbidden('no_permission');
      },
    });
  }
  await app.listen(0, '127.0.0.1');
  const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
  return { app, moduleRef, baseUrl: `http://127.0.0.1:${port}`, close: () => app.close() };
}
