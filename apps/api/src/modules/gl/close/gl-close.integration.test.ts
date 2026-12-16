// Integration tests of GlCloseService / GlCloseController (P7 unit F25): C1 to C8, P1, P2.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/close/gl-close.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  CloseChecklistDtoSchema,
  DEFAULT_ROLE_PERMISSIONS,
  GL_PERIOD_REOPEN_DOCUMENT_TYPE,
  PERIOD_CLOSE_ITEM_KEYS,
  type CloseCheckResult,
  type CloseChecklistDto,
  type FiscalPeriodDto,
  type FiscalYearDto,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB, type Db } from '../../../platform/db/db.module';
import { type TxScope } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlPosterService } from '../engine/gl-poster.service';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { PostingLoaderRegistry } from '../engine/posting-loader.registry';
import { LedgerService } from '../../ledger/ledger.service';
import { CloseCheckRegistry } from '../periods/close-check.registry';
import { GlPeriodReopenSubject } from '../periods/gl-period-reopen.subject';
import { GlPeriodsCaller } from '../periods/gl-periods.caller';
import { GlPeriodsController } from '../periods/gl-periods.controller';
import { GL_PERIOD_REOPEN_WORKFLOW_SPEC } from '../periods/gl-periods.rules';
import { GlPeriodsService } from '../periods/gl-periods.service';
import { registerPassingChecks } from './close-checks.test-helpers';
import { GlCloseCaller } from './gl-close.caller';
import { GlCloseController } from './gl-close.controller';
import { GlCloseService } from './gl-close.service';
import { GlYearCloseService } from './gl-year-close.service';
import { InventoryCloseCheck } from './inventory.check';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let audit: AuditService;
let approvals: ApprovalsService;
const ledger = new LedgerService();

interface World {
  scope: TxScope;
  idpOrgId: string;
  finance1: string;
  finance2: string;
  founder: string;
}

const current: {
  world: World | null;
  userId: string;
  role: RoleKey;
  grants?: Map<Permission, Scope>;
} = { world: null, userId: '', role: 'finance' };

function as(
  w: World,
  userId: string,
  role: RoleKey = 'finance',
  grants?: Map<Permission, Scope>,
): void {
  current.world = w;
  current.userId = userId;
  current.role = role;
  current.grants = grants;
}

const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...current.world!.scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: current.world!.idpOrgId,
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants:
    current.grants ??
    (new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[current.role])) as Map<Permission, Scope>),
});

const caller = {
  current: () => ({
    scope: current.world!.scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'gl-close-test' },
    principal: principalNow(),
  }),
};

const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};

const rolesOf = new Map<string, Record<string, string[]>>();
const directory = {
  userIdsWithRole: vi.fn((scope: TxScope, role: string) =>
    Promise.resolve(rolesOf.get(scope.tenantId)?.[role] ?? []),
  ),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

const key = () => randomUUID();

async function httpErrorOf(run: () => Promise<unknown>): Promise<HttpException> {
  try {
    await run();
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

const bodyOf = (e: HttpException) =>
  e.getResponse() as {
    code?: string;
    message?: string;
    reason?: string;
    details?: Record<string, string>;
  };

async function asSystem(
  w: { scope: TxScope },
  work: (c: PoolClient) => Promise<unknown>,
): Promise<void> {
  const c = await ownerPool.connect();
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': w.scope.tenantId,
      'bos.organization_id': w.scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:gl-close-test',
      'bos.correlation_id': randomUUID(),
    })) {
      await c.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    await work(c);
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function setBooksLive(w: World): Promise<void> {
  await asSystem(w, (c) =>
    c.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, current_generation)
       VALUES ($1, $2, 'live', now(), $3::uuid, 1)
       ON CONFLICT (tenant_id, organization_id) DO UPDATE
         SET state = 'live', opened_at = now(), opened_by = $3::uuid, current_generation = 1`,
      [w.scope.tenantId, w.scope.organizationId, w.finance1],
    ),
  );
}

async function newWorld(): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const scope = { tenantId, organizationId };
  const staff = async (roleKey: string) =>
    (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: [roleKey] })).userId;
  const w: World = {
    scope,
    idpOrgId,
    finance1: await staff('finance'),
    finance2: await staff('finance'),
    founder: await staff('founder'),
  };
  rolesOf.set(tenantId, {
    finance: [w.finance1, w.finance2],
    founder: [w.founder],
  });
  return w;
}

async function publishWorkflow(
  w: World,
  spec: unknown = GL_PERIOD_REOPEN_WORKFLOW_SPEC,
): Promise<void> {
  as(w, w.founder, 'founder');
  const clock = () => new Date();
  const admin = new ApprovalsAdminService(db, audit, caller, clock);
  const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), clock);
  await admin.createWorkflow({ key: GL_PERIOD_REOPEN_DOCUMENT_TYPE, name: 'Period reopen', spec });
  await publisher.publish(GL_PERIOD_REOPEN_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);
}

async function decide(w: World, userId: string, role: RoleKey, requestId: string): Promise<void> {
  as(w, userId, role);
  const { rows } = await ownerPool.query<{ version: number }>(
    'SELECT version FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  await approvals.act(requestId, { action: 'approve', expectedVersion: rows[0]!.version }, key());
}

interface App {
  periods: GlPeriodsController;
  closeCtl: GlCloseController;
  close: GlCloseService;
  periodsService: GlPeriodsService;
  registry: CloseCheckRegistry;
}

const apps: App[] = [];
let subjectRegistered = false;

async function buildApp(options: {
  bankAnswer: () => CloseCheckResult;
  register: (registry: CloseCheckRegistry, bankAnswer: () => CloseCheckResult) => void;
}): Promise<App> {
  const registry = new CloseCheckRegistry();
  options.register(registry, options.bankAnswer);
  const events = new EventsService();
  const roleCache = new RoleCache(db);
  const moduleRef = await Test.createTestingModule({
    controllers: [GlPeriodsController, GlCloseController],
    providers: [
      GlPeriodsService,
      GlCloseService,
      GlYearCloseService,
      { provide: DB, useValue: db },
      { provide: GlPeriodsCaller, useValue: caller },
      { provide: GlCloseCaller, useValue: caller },
      { provide: AuditService, useValue: audit },
      { provide: ApprovalsService, useValue: approvals },
      { provide: EventsService, useValue: events },
      { provide: CloseCheckRegistry, useValue: registry },
      { provide: LedgerService, useValue: ledger },
      {
        provide: GlPosterService,
        useValue: new GlPosterService(
          {} as never,
          {} as never,
          new PostingLoaderRegistry(),
          new PostingGateRegistry(),
          {} as never,
          {} as never,
        ),
      },
      { provide: RoleCache, useValue: roleCache },
    ],
  }).compile();
  const periodsService = moduleRef.get(GlPeriodsService);
  const close = moduleRef.get(GlCloseService);
  if (!subjectRegistered) {
    approvals.registerSubject(new GlPeriodReopenSubject(periodsService));
    subjectRegistered = true;
  }
  close.onModuleInit();
  const app: App = {
    periods: moduleRef.get(GlPeriodsController),
    closeCtl: moduleRef.get(GlCloseController),
    close,
    periodsService,
    registry,
  };
  apps.push(app);
  return app;
}

async function createYear(app: App, w: World, fiscalYear = '2082/83'): Promise<FiscalYearDto> {
  as(w, w.finance1);
  return app.periods.createYear(key(), { fiscalYear });
}

async function softCloseM1(app: App, w: World, fiscalYear = '2082/83'): Promise<FiscalPeriodDto> {
  const year = await createYear(app, w, fiscalYear);
  const first = year.periods[0]!;
  return app.periods.softClose(first.id, key(), { expectedVersion: first.version });
}

async function checklist(app: App, periodId: string): Promise<CloseChecklistDto> {
  return app.closeCtl.getChecklist(periodId);
}

async function signAll(
  app: App,
  w: World,
  periodId: string,
  userId: string,
  except: readonly string[] = [],
): Promise<void> {
  as(w, userId);
  let dto = await checklist(app, periodId);
  for (const item of dto.items) {
    if (except.includes(item.key)) continue;
    if (item.state !== 'open') continue;
    dto = await app.closeCtl.sign(periodId, item.key, key(), {
      expectedVersion: item.version,
    });
    expect(dto.items.find((i) => i.key === item.key)?.state).toBe('done');
  }
}

async function auditCount(w: World, action: string, entityId?: string): Promise<number> {
  const { rows } = await ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit.audit_events
      WHERE tenant_id = $1 AND action = $2 AND ($3::text IS NULL OR entity_id = $3::text)`,
    [w.scope.tenantId, action, entityId ?? null],
  );
  return rows[0]!.n;
}

async function insertAccount(
  w: World,
  code: string,
  type: string,
  normalSide: string,
): Promise<string> {
  const c = await appPool.connect();
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': w.scope.tenantId,
      'bos.organization_id': w.scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:gl-close-test',
      'bos.correlation_id': randomUUID(),
    })) {
      await c.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from)
       VALUES ($1, $2, $3, $3, $4, $5, '2020-01-01') RETURNING id`,
      [w.scope.tenantId, w.scope.organizationId, code, type, normalSide],
    );
    await c.query('COMMIT');
    return rows[0]!.id;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function insertJournal(
  w: World,
  accountingDate: string,
  lines: { accountId: string; debit: string; credit: string }[],
): Promise<void> {
  const total = lines.reduce((sum, line) => sum + Number(line.debit), 0);
  const sourceId = randomUUID();
  const c = await appPool.connect();
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': w.scope.tenantId,
      'bos.organization_id': w.scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:gl-close-test',
      'bos.correlation_id': randomUUID(),
    })) {
      await c.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    const ev = await c.query<{ id: string }>(
      `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event, accounting_date)
       VALUES ($1, $2, 'tax_invoice', $3, 'invoice_issued', $4) RETURNING id`,
      [w.scope.tenantId, w.scope.organizationId, sourceId, accountingDate],
    );
    const journal = await c.query<{ id: string }>(
      `INSERT INTO app.journals
         (tenant_id, organization_id, generation, posting_event_id, accounting_date, document_date,
          journal_type, source_type, source_id, total_npr)
       VALUES ($1, $2, 1, $3, $4, $4, 'system', 'tax_invoice', $5, $6) RETURNING id`,
      [
        w.scope.tenantId,
        w.scope.organizationId,
        ev.rows[0]!.id,
        accountingDate,
        sourceId,
        total.toFixed(2),
      ],
    );
    for (const [index, line] of lines.entries()) {
      await c.query(
        `INSERT INTO app.journal_lines
           (tenant_id, organization_id, journal_id, line_no, gl_account_id, debit_npr, credit_npr,
            currency, amount, fx_rate, accounting_date, generation)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'NPR', $8, 1, $9, 1)`,
        [
          w.scope.tenantId,
          w.scope.organizationId,
          journal.rows[0]!.id,
          index + 1,
          line.accountId,
          line.debit,
          line.credit,
          line.debit !== '0.00' ? line.debit : line.credit,
          accountingDate,
        ],
      );
    }
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

const passing: CloseCheckResult = { ok: true, blockers: 0, detail: 'Stub check passes' };

let mainBankAnswer: CloseCheckResult = { ok: true, blockers: 0, detail: 'Stub check passes' };

function registerMain(registry: CloseCheckRegistry): void {
  registerPassingChecks(registry, ['bank_reconciliations', 'inventory']);
  registry.register({
    key: 'bank_reconciliations',
    run: () => Promise.resolve(mainBankAnswer),
  });
  new InventoryCloseCheck(registry, {} as never).onModuleInit();
}

let mainApp: App;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  audit = new AuditService(db);
  approvals = new ApprovalsService(db, audit, notify, directory, caller, () => new Date());
  mainApp = await buildApp({
    bankAnswer: () => mainBankAnswer,
    register: (registry) => registerMain(registry),
  });
  vi.clearAllMocks();
}, 180_000);

afterEach(() => {
  mainBankAnswer = passing;
  vi.clearAllMocks();
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('C1: the first read creates eleven items and stores each check result', () => {
  let app: App;
  beforeAll(async () => {
    app = await buildApp({
      bankAnswer: () => ({ ok: false, blockers: 2, detail: '2 accounts' }),
      register: (registry) => {
        registry.register({
          key: 'bank_reconciliations',
          run: () => Promise.resolve({ ok: false, blockers: 2, detail: '2 accounts' }),
        });
        new InventoryCloseCheck(registry, {} as never).onModuleInit();
      },
    });
  });

  it('the first read creates eleven items and stores each check result', async () => {
    const w = await newWorld();
    await setBooksLive(w);
    const soft = await softCloseM1(app, w);
    as(w, w.finance1);
    const dto = CloseChecklistDtoSchema.parse(await checklist(app, soft.id));
    expect(dto.items.map((item) => item.key)).toEqual([...PERIOD_CLOSE_ITEM_KEYS]);
    const bank = dto.items.find((item) => item.key === 'bank_reconciliations')!;
    expect(bank.checkResult).toEqual({ ok: false, blockers: 2, detail: '2 accounts' });
    expect(bank.blockerCount).toBe(2);
    expect(bank.checkInstalled).toBe(true);
    const inventory = dto.items.find((item) => item.key === 'inventory')!;
    expect(inventory.checkInstalled).toBe(true);
    for (const item of dto.items.filter(
      (i) => i.key !== 'bank_reconciliations' && i.key !== 'inventory',
    )) {
      expect(item.checkResult).toEqual({
        ok: false,
        blockers: 0,
        detail: 'No check installed',
      });
      expect(item.checkInstalled).toBe(false);
    }
    expect(dto.canHardClose).toBe(false);

    // A holder of only gl.report.read may read.
    as(w, w.finance1, 'finance', new Map([['gl.report.read', 'all']]) as Map<Permission, Scope>);
    await expect(checklist(app, soft.id)).resolves.toBeDefined();

    // A user with neither key gets 403.
    as(w, w.finance1, 'finance', new Map() as Map<Permission, Scope>);
    const err = await httpErrorOf(() => checklist(app, soft.id));
    expect(err.getStatus()).toBe(403);
  });
});

describe('main checklist flows', () => {
  it('C2: a second read refreshes results and keeps signatures', async () => {
    const w = await newWorld();
    await setBooksLive(w);
    const soft = await softCloseM1(mainApp, w);
    as(w, w.finance1);
    let dto = await checklist(mainApp, soft.id);
    const inventory = dto.items.find((item) => item.key === 'inventory')!;
    dto = await mainApp.closeCtl.sign(soft.id, 'inventory', key(), {
      expectedVersion: inventory.version,
    });
    expect(dto.items.find((item) => item.key === 'inventory')?.state).toBe('done');
    const signer = dto.items.find((item) => item.key === 'inventory')?.signedBy;

    mainBankAnswer = { ok: false, blockers: 1, detail: '1 account' };
    dto = await checklist(mainApp, soft.id);
    expect(dto.items.find((item) => item.key === 'bank_reconciliations')?.checkResult.ok).toBe(
      false,
    );
    mainBankAnswer = passing;
    dto = await checklist(mainApp, soft.id);
    expect(dto.items.find((item) => item.key === 'bank_reconciliations')?.checkResult.ok).toBe(
      true,
    );
    const inv = dto.items.find((item) => item.key === 'inventory')!;
    expect(inv.state).toBe('done');
    expect(inv.signedBy).toBe(signer);

    const before = await ownerPool.query<{ id: string; updated_at: string }>(
      'SELECT id, updated_at::text FROM app.period_close_items WHERE tenant_id = $1 ORDER BY id',
      [w.scope.tenantId],
    );
    await checklist(mainApp, soft.id);
    const after = await ownerPool.query<{ id: string; updated_at: string }>(
      'SELECT id, updated_at::text FROM app.period_close_items WHERE tenant_id = $1 ORDER BY id',
      [w.scope.tenantId],
    );
    expect(after.rows).toEqual(before.rows);
  });

  it('C3: sign stores the person and refuses a failing item', async () => {
    const w = await newWorld();
    await setBooksLive(w);
    const soft = await softCloseM1(mainApp, w);
    as(w, w.finance1);
    let dto = await checklist(mainApp, soft.id);
    let bank = dto.items.find((item) => item.key === 'bank_reconciliations')!;
    mainBankAnswer = { ok: false, blockers: 3, detail: 'bad' };
    const refused = await httpErrorOf(() =>
      mainApp.closeCtl.sign(soft.id, 'bank_reconciliations', key(), {
        expectedVersion: bank.version,
      }),
    );
    expect(refused.getStatus()).toBe(409);
    expect(bodyOf(refused).code).toBe('close_item_has_blockers');

    mainBankAnswer = passing;
    const signed = await mainApp.closeCtl.sign(soft.id, 'bank_reconciliations', key(), {
      expectedVersion: bank.version,
    });
    bank = signed.items.find((item) => item.key === 'bank_reconciliations')!;
    expect(bank.state).toBe('done');
    expect(bank.signedByName).not.toBeNull();
    expect(bank.version).toBe(2);
    expect(await auditCount(w, 'gl.close_item.signed', bank.id)).toBe(1);

    const stale = await httpErrorOf(() =>
      mainApp.closeCtl.sign(soft.id, 'bank_reconciliations', key(), {
        expectedVersion: bank.version - 1,
      }),
    );
    expect(stale.getStatus()).toBe(409);
    expect(bodyOf(stale).code).toBe('conflict');

    const year = await createYear(mainApp, w, '2081/82');
    const openPeriod = year.periods.find((p) => p.status === 'open')!;
    const openErr = await httpErrorOf(() =>
      mainApp.closeCtl.sign(openPeriod.id, 'inventory', key(), { expectedVersion: 1 }),
    );
    expect(openErr.getStatus()).toBe(409);
    expect(bodyOf(openErr).code).toBe('invalid_transition');
  });

  it('C4: waive needs a reason and is refused for the two posting items', async () => {
    const w = await newWorld();
    await setBooksLive(w);
    const soft = await softCloseM1(mainApp, w);
    mainBankAnswer = { ok: false, blockers: 1, detail: 'bad' };
    as(w, w.finance1);
    const dto = await checklist(mainApp, soft.id);
    const bank = dto.items.find((item) => item.key === 'bank_reconciliations')!;
    const waived = await mainApp.closeCtl.waive(soft.id, 'bank_reconciliations', key(), {
      expectedVersion: bank.version,
      note: 'Bank statement is late',
    });
    const item = waived.items.find((i) => i.key === 'bank_reconciliations')!;
    expect(item.state).toBe('waived');
    expect(item.note).toBe('Bank statement is late');
    expect(await auditCount(w, 'gl.close_item.waived', item.id)).toBe(1);

    const unposted = waived.items.find((i) => i.key === 'unposted_events')!;
    const err = await httpErrorOf(() =>
      mainApp.closeCtl.waive(soft.id, 'unposted_events', key(), {
        expectedVersion: unposted.version,
        note: 'Waive anyway',
      }),
    );
    expect(err.getStatus()).toBe(409);
    expect(bodyOf(err).code).toBe('close_item_not_waivable');
  });

  it('C5: hard close is refused while an item is open, and a waived failing item passes', async () => {
    const w = await newWorld();
    await setBooksLive(w);
    const soft = await softCloseM1(mainApp, w);
    mainBankAnswer = { ok: false, blockers: 1, detail: 'bad' };
    await signAll(mainApp, w, soft.id, w.finance1, ['bank_reconciliations']);
    as(w, w.finance2);
    const refused = await httpErrorOf(() =>
      mainApp.periods.hardClose(soft.id, key(), { expectedVersion: soft.version }),
    );
    expect(refused.getStatus()).toBe(409);
    expect(bodyOf(refused).code).toBe('close_checklist_open');
    expect(bodyOf(refused).details).toEqual({ keys: 'bank_reconciliations' });

    const dto = await checklist(mainApp, soft.id);
    const bank = dto.items.find((item) => item.key === 'bank_reconciliations')!;
    await mainApp.closeCtl.waive(soft.id, 'bank_reconciliations', key(), {
      expectedVersion: bank.version,
      note: 'Approved exception',
    });
    const closed = await mainApp.periods.hardClose(soft.id, key(), {
      expectedVersion: soft.version,
    });
    expect(closed.status).toBe('hard_closed');
  });

  it('C6: a signed item that fails later blocks the hard close', async () => {
    const w = await newWorld();
    await setBooksLive(w);
    const soft = await softCloseM1(mainApp, w);
    await signAll(mainApp, w, soft.id, w.finance1);
    mainBankAnswer = { ok: false, blockers: 1, detail: 'bad later' };
    as(w, w.finance2);
    const refused = await httpErrorOf(() =>
      mainApp.periods.hardClose(soft.id, key(), { expectedVersion: soft.version }),
    );
    expect(refused.getStatus()).toBe(409);
    expect(bodyOf(refused).code).toBe('period_has_blockers');
    expect(bodyOf(refused).details).toEqual({ keys: 'bank_reconciliations' });
    as(w, w.finance1);
    expect((await checklist(mainApp, soft.id)).period.status).toBe('soft_closed');
  });

  it('C8: an installed check answering not applicable is signed like a passing one', async () => {
    const w = await newWorld();
    await setBooksLive(w);
    const soft = await softCloseM1(mainApp, w);
    mainBankAnswer = {
      ok: true,
      blockers: 0,
      detail: 'No bank accounts',
      notApplicable: true,
    };
    as(w, w.finance1);
    await signAll(mainApp, w, soft.id, w.finance1, ['bank_reconciliations']);
    let dto = await checklist(mainApp, soft.id);
    let bank = dto.items.find((i) => i.key === 'bank_reconciliations')!;
    expect(bank.checkResult.notApplicable).toBe(true);
    expect(bank.checkInstalled).toBe(true);
    expect(bank.state).toBe('open');

    as(w, w.finance2);
    const refused = await httpErrorOf(() =>
      mainApp.periods.hardClose(soft.id, key(), { expectedVersion: soft.version }),
    );
    expect(refused.getStatus()).toBe(409);
    expect(bodyOf(refused).code).toBe('close_checklist_open');
    expect(bodyOf(refused).details).toEqual({ keys: 'bank_reconciliations' });

    dto = await mainApp.closeCtl.sign(soft.id, 'bank_reconciliations', key(), {
      expectedVersion: bank.version,
    });
    bank = dto.items.find((i) => i.key === 'bank_reconciliations')!;
    expect(bank.state).toBe('done');
    const closed = await mainApp.periods.hardClose(soft.id, key(), {
      expectedVersion: soft.version,
    });
    expect(closed.status).toBe('hard_closed');
  });

  it('P1: hard close stores one balance row per account', async () => {
    const w = await newWorld();
    await setBooksLive(w);
    const year = await createYear(mainApp, w);
    const first = year.periods[0]!;
    const cash = await insertAccount(w, 'CASH', 'asset', 'debit');
    const sales = await insertAccount(w, 'SALES', 'income', 'credit');
    const equity = await insertAccount(w, 'EQUITY', 'equity', 'credit');
    const dayBefore = new Date(`${first.startDate}T00:00:00Z`);
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    const openingDate = dayBefore.toISOString().slice(0, 10);
    await insertJournal(w, openingDate, [
      { accountId: cash, debit: '500.00', credit: '0.00' },
      { accountId: equity, debit: '0.00', credit: '500.00' },
    ]);
    await insertJournal(w, first.startDate, [
      { accountId: cash, debit: '1000.00', credit: '0.00' },
      { accountId: sales, debit: '0.00', credit: '1000.00' },
    ]);
    as(w, w.finance1);
    const soft = await mainApp.periods.softClose(first.id, key(), {
      expectedVersion: first.version,
    });
    await signAll(mainApp, w, soft.id, w.finance1);
    as(w, w.finance2);
    const closed = await mainApp.periods.hardClose(soft.id, key(), {
      expectedVersion: soft.version,
    });
    expect(closed.status).toBe('hard_closed');

    const { rows } = await ownerPool.query<{
      gl_account_id: string;
      opening_npr: string;
      debit_npr: string;
      credit_npr: string;
      closing_npr: string;
      revision: number;
    }>(
      `SELECT gl_account_id, opening_npr::text, debit_npr::text, credit_npr::text,
              closing_npr::text, revision
         FROM app.period_balances WHERE tenant_id = $1 AND fiscal_period_id = $2`,
      [w.scope.tenantId, soft.id],
    );
    const cashRow = rows.find((r) => r.gl_account_id === cash)!;
    expect(cashRow).toMatchObject({
      opening_npr: '500.00',
      debit_npr: '1000.00',
      credit_npr: '0.00',
      closing_npr: '1500.00',
      revision: 1,
    });
    const salesRow = rows.find((r) => r.gl_account_id === sales)!;
    expect(salesRow.closing_npr).toBe('-1000.00');
    as(w, w.finance1);
    expect((await checklist(mainApp, soft.id)).status).toBe('complete');
  });

  it('P2: a reopen and a second hard close add revision 2 and keep revision 1', async () => {
    const w = await newWorld();
    await setBooksLive(w);
    await publishWorkflow(w);
    const year = await createYear(mainApp, w);
    const first = year.periods[0]!;
    const cash = await insertAccount(w, 'CASH', 'asset', 'debit');
    const sales = await insertAccount(w, 'SALES', 'income', 'credit');
    const equity = await insertAccount(w, 'EQUITY', 'equity', 'credit');
    const dayBefore = new Date(`${first.startDate}T00:00:00Z`);
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    await insertJournal(w, dayBefore.toISOString().slice(0, 10), [
      { accountId: cash, debit: '500.00', credit: '0.00' },
      { accountId: equity, debit: '0.00', credit: '500.00' },
    ]);
    await insertJournal(w, first.startDate, [
      { accountId: cash, debit: '1000.00', credit: '0.00' },
      { accountId: sales, debit: '0.00', credit: '1000.00' },
    ]);
    as(w, w.finance1);
    const soft = await mainApp.periods.softClose(first.id, key(), {
      expectedVersion: first.version,
    });
    await signAll(mainApp, w, soft.id, w.finance1);
    as(w, w.finance2);
    const closed = await mainApp.periods.hardClose(soft.id, key(), {
      expectedVersion: soft.version,
    });

    as(w, w.finance1);
    const requested = await mainApp.periods.requestReopen(soft.id, key(), {
      expectedVersion: closed.version,
      reason: 'Late document',
    });
    await decide(w, w.founder, 'founder', requested.reopenRequestId!);
    as(w, w.finance1);
    expect((await checklist(mainApp, soft.id)).status).toBe('open');

    await insertJournal(w, first.startDate, [
      { accountId: cash, debit: '100.00', credit: '0.00' },
      { accountId: sales, debit: '0.00', credit: '100.00' },
    ]);
    const reopened = (await mainApp.periods.listYears()).find((y) => y.id === year.id)!.periods[0]!;
    await signAll(mainApp, w, soft.id, w.finance1);
    as(w, w.finance2);
    const closedAgain = await mainApp.periods.hardClose(soft.id, key(), {
      expectedVersion: reopened.version,
    });
    expect(closedAgain.status).toBe('hard_closed');

    const { rows } = await ownerPool.query<{
      gl_account_id: string;
      closing_npr: string;
      revision: number;
    }>(
      `SELECT gl_account_id, closing_npr::text, revision
         FROM app.period_balances WHERE tenant_id = $1 AND fiscal_period_id = $2
        ORDER BY revision, gl_account_id`,
      [w.scope.tenantId, soft.id],
    );
    const rev1Cash = rows.find((r) => r.revision === 1 && r.gl_account_id === cash)!;
    expect(rev1Cash.closing_npr).toBe('1500.00');
    const rev2Cash = rows.find((r) => r.revision === 2 && r.gl_account_id === cash)!;
    expect(rev2Cash.closing_npr).toBe('1600.00');
  });
});

describe('C7: a key with no installed check blocks the hard close by name, also when its item is waived (R-17)', () => {
  let app: App;
  beforeAll(async () => {
    app = await buildApp({
      bankAnswer: () => passing,
      register: (registry) => {
        registerPassingChecks(registry, [
          'bank_reconciliations',
          'inventory',
          'payroll_run_locked',
        ]);
        registry.register({
          key: 'bank_reconciliations',
          run: () => Promise.resolve(passing),
        });
        new InventoryCloseCheck(registry, {} as never).onModuleInit();
      },
    });
  });

  it('refuses hard close naming payroll_run_locked', async () => {
    const w = await newWorld();
    await setBooksLive(w);
    const soft = await softCloseM1(app, w);
    as(w, w.finance2);
    let dto = await checklist(app, soft.id);
    for (const item of dto.items) {
      if (item.key === 'payroll_run_locked') continue;
      dto = await app.closeCtl.sign(soft.id, item.key, key(), {
        expectedVersion: item.version,
      });
    }
    const payroll = dto.items.find((item) => item.key === 'payroll_run_locked')!;
    dto = await app.closeCtl.waive(soft.id, 'payroll_run_locked', key(), {
      expectedVersion: payroll.version,
      note: 'No payroll this month',
    });
    const after = dto.items.find((item) => item.key === 'payroll_run_locked')!;
    expect(after.checkInstalled).toBe(false);
    expect(dto.canHardClose).toBe(false);

    const signErr = await httpErrorOf(() =>
      app.closeCtl.sign(soft.id, 'payroll_run_locked', key(), {
        expectedVersion: after.version,
      }),
    );
    expect(signErr.getStatus()).toBe(409);
    expect(bodyOf(signErr).code).toBe('close_check_missing');
    expect(bodyOf(signErr).details).toEqual({ keys: 'payroll_run_locked' });

    const hardErr = await httpErrorOf(() =>
      app.periods.hardClose(soft.id, key(), { expectedVersion: soft.version }),
    );
    expect(hardErr.getStatus()).toBe(409);
    expect(bodyOf(hardErr).code).toBe('close_check_missing');
    expect(bodyOf(hardErr).message).toBe('No close check is installed for payroll_run_locked');
    expect(bodyOf(hardErr).details).toEqual({ keys: 'payroll_run_locked' });

    const period = await ownerPool.query<{ status: string }>(
      'SELECT status FROM app.fiscal_periods WHERE id = $1',
      [soft.id],
    );
    expect(period.rows[0]?.status).toBe('soft_closed');
    const balances = await ownerPool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.period_balances WHERE tenant_id = $1',
      [w.scope.tenantId],
    );
    expect(balances.rows[0]?.n).toBe(0);
  });
});
