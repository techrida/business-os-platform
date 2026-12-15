// Integration test helpers for payroll configuration (P7 F28): the real Nest providers and controller with a
// faked caller over the test database, and worlds of one tenant and entity each. The test file owns the pg pools.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission, Scope } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, type FixturePool } from '@bos/db';
import { Test, type TestingModule } from '@nestjs/testing';
import { sql } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import { DB, type Db } from '../../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../../platform/db/tx';
import { ExampleConfigRegistry } from '../../../gl/engine/example-config.registry';
import { GlLinkOwnerRegistry } from '../../../ledger/gl-link-owner.registry';
import { PayrollComponentsService } from '../payroll-components.service';
import { PayrollConfigCaller, type PayrollConfigCallerInfo } from '../payroll-config.caller';
import { PayrollConfigController } from '../payroll-config.controller';
import { PayrollConfigModule } from '../payroll-config.module';
import { PayrollLockedCheck } from '../payroll-locked-check';
import { PayrollTablesService } from '../payroll-tables.service';
import { PayrollTestCalculationService } from '../payroll-test-calculation.service';

export interface World {
  scope: TxScope;
  userId: string;
  idpOrgId: string;
}

interface CallerState {
  scope: TxScope;
  userId: string;
  orgKind: 'staff' | 'customer' | 'vendor';
  status: 'active' | 'inactive';
  grants: Map<Permission, Scope>;
}

export interface HarnessInputs {
  appPool: FixturePool;
  db: Db;
}

export class PayrollHarness {
  readonly appPool: FixturePool;
  readonly db: Db;
  readonly audit: AuditService;
  readonly moduleRef: TestingModule;
  readonly controller: PayrollConfigController;
  readonly components: PayrollComponentsService;
  readonly tables: PayrollTablesService;
  readonly calculation: PayrollTestCalculationService;
  readonly locked: PayrollLockedCheck;
  readonly linkOwners = new GlLinkOwnerRegistry();
  readonly examples = new ExampleConfigRegistry();
  readonly state: CallerState;
  private initialized = false;

  private constructor(appPool: FixturePool, db: Db, moduleRef: TestingModule, state: CallerState) {
    this.appPool = appPool;
    this.db = db;
    this.moduleRef = moduleRef;
    this.audit = new AuditService(db);
    this.state = state;
    this.controller = moduleRef.get(PayrollConfigController);
    this.components = moduleRef.get(PayrollComponentsService);
    this.tables = moduleRef.get(PayrollTablesService);
    this.calculation = moduleRef.get(PayrollTestCalculationService);
    this.locked = moduleRef.get(PayrollLockedCheck);
  }

  static async create({ appPool, db }: HarnessInputs): Promise<PayrollHarness> {
    const audit = new AuditService(db);
    const state: CallerState = {
      scope: { tenantId: '', organizationId: '' },
      userId: '',
      orgKind: 'staff',
      status: 'active',
      grants: new Map(),
    };
    const caller = {
      current: (): PayrollConfigCallerInfo => {
        const principal: Principal = {
          userId: state.userId,
          zitadelUserId: 'z-test',
          tenantId: state.scope.tenantId,
          organizationId: state.scope.organizationId,
          orgKind: state.orgKind,
          partyId: state.orgKind === 'staff' ? null : '33333333-3333-4333-8333-333333333333',
          idpOrgId: 'unused',
          roles: [],
          departmentId: null,
          status: state.status,
          grants: state.grants,
        };
        return {
          scope: state.scope,
          actor: { kind: 'user', id: state.userId, correlationId: 'test-corr' },
          principal,
        };
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [PayrollConfigController],
      providers: [
        PayrollLockedCheck,
        PayrollComponentsService,
        PayrollTablesService,
        PayrollTestCalculationService,
        { provide: DB, useValue: db },
        { provide: PayrollConfigCaller, useValue: caller },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    return new PayrollHarness(appPool, db, moduleRef, state);
  }

  async close(): Promise<void> {
    await this.moduleRef.close();
  }

  async newWorld(): Promise<World> {
    const tenant = await createTenantWithEntity(this.appPool);
    const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
    const { userId } = await createStaffUser(this.appPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
    });
    return { scope, userId, idpOrgId: tenant.idpOrgId };
  }

  /** A second legal entity of the same tenant. */
  async newEntity(world: World): Promise<TxScope> {
    const id = randomUUID();
    await withTx(this.db, world.scope, systemActor('payroll-test'), async (tx) => {
      await tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
            VALUES (${id}, ${world.scope.tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
      );
    });
    return { tenantId: world.scope.tenantId, organizationId: id };
  }

  /** Makes the next controller call act as `world` with the given permissions (default payroll.config.write). */
  act(
    world: World,
    grants: readonly Permission[] = ['payroll.config.write'],
    over: { orgKind?: CallerState['orgKind']; status?: CallerState['status'] } = {},
  ): void {
    this.state.scope = world.scope;
    this.state.userId = world.userId;
    this.state.grants = new Map<Permission, Scope>(grants.map((permission) => [permission, 'all']));
    this.state.orgKind = over.orgKind ?? 'staff';
    this.state.status = over.status ?? 'active';
  }

  /** Runs PayrollConfigModule.onModuleInit once on the harness registries. */
  initModule(): void {
    if (this.initialized) return;
    new PayrollConfigModule(this.linkOwners, this.examples).onModuleInit();
    this.initialized = true;
  }

  async count(
    table: 'payroll_components' | 'payroll_component_versions' | 'payroll_tables',
    scope: TxScope,
  ): Promise<number> {
    return withTx(this.db, scope, systemActor('payroll-test'), async (tx) => {
      const result = await tx.execute<{ count: number }>(
        sql`SELECT count(*)::int AS count FROM ${sql.raw(`app.${table}`)}
            WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}`,
      );
      return result.rows[0]?.count ?? 0;
    });
  }

  async auditCount(scope: TxScope): Promise<number> {
    return withTx(this.db, scope, systemActor('payroll-test'), async (tx) => {
      const result = await tx.execute<{ count: number }>(
        sql`SELECT count(*)::int AS count FROM audit.audit_events
            WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}`,
      );
      return result.rows[0]?.count ?? 0;
    });
  }
}
