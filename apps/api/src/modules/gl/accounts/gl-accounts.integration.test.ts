// The chart of accounts module (P7 unit F04) on a real, migrated postgres (Testcontainers, needs Docker): accounts,
// the default chart, the frozen and control rules, account roles and links, and changes that wait for a second Finance
// person once the books leave setup. Real: migrations as bos_owner, queries as the no-RLS test role, the controller
// and the three services wired by Nest, the real ApprovalsService with the gl_config_change workflow published
// through ApprovalsAdminService, AuditService and the as-built link owners. Faked: notify, the role directory, the
// request caller.
// Run: pnpm --filter @bos/api exec vitest run src/modules/gl/accounts/gl-accounts.integration.test.ts
//
// Each test uses its own tenant, so the books state and the approver counts never leak between tests.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  GL_CONFIG_CHANGE_DOCUMENT_TYPE,
  type CreateGlAccountBody,
  type GlAccountDto,
  type GlConfigChangeDto,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  createCompanyBankAccount,
  createExpenseAccount,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { kathmanduDateString } from '@bos/locale';
import { HttpException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Response } from 'express';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlLinkOwnerRegistry } from '../../ledger/gl-link-owner.registry';
import { registerAsBuiltLinkOwners } from './as-built-link-owners';
import { DEFAULT_CHART } from './default-chart';
import { GlAccountMapService } from './gl-account-map.service';
import { GlAccountsCaller } from './gl-accounts.caller';
import { GlAccountsController } from './gl-accounts.controller';
import { GL_CONFIG_CHANGE_WORKFLOW_SPEC } from './gl-accounts.rules';
import { GlAccountsService } from './gl-accounts.service';
import { GlConfigChangeSubject } from './gl-config-change.subject';
import { GlConfigChangesService } from './gl-config-changes.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let audit: AuditService;
let approvals: ApprovalsService;
let controller: GlAccountsController;

interface World {
  scope: TxScope;
  finance1: string;
  finance2: string | null;
  accountant1: string | null;
  founder: string;
}

// ------------------------------------------------------------------------------------------ request caller

const current: { world: World | null; userId: string; role: RoleKey } = {
  world: null,
  userId: '',
  role: 'finance',
};
/** The caller becomes this user of the world, with the default grants of the role. */
function as(w: World, userId: string, role: RoleKey = 'finance'): void {
  current.world = w;
  current.userId = userId;
  current.role = role;
}
const scopeNow = (): TxScope => current.world!.scope;
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...scopeNow(),
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[current.role])) as Map<Permission, Scope>,
});
const caller = {
  current: () => ({
    scope: scopeNow(),
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'gl-accounts-test' },
    principal: principalNow(),
  }),
};
const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};
/** Role members of each tenant, filled by newWorld. */
const rolesOf = new Map<string, Record<string, string[]>>();
const directory = {
  userIdsWithRole: vi.fn((scope: TxScope, role: string) =>
    Promise.resolve(rolesOf.get(scope.tenantId)?.[role] ?? []),
  ),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

// ------------------------------------------------------------------------------------------------ fixtures

/**
 * A tenant with finance1, finance2 (role finance), accountant1 (role accountant) and a founder, and the
 * gl_config_change workflow published. `onlyFinance1` leaves out finance2 and accountant1.
 */
async function newWorld(opts: { onlyFinance1?: boolean } = {}): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const scope = { tenantId, organizationId };
  const staff = async (roleKey: string) =>
    (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: [roleKey] })).userId;
  const finance1 = await staff('finance');
  const finance2 = opts.onlyFinance1 ? null : await staff('finance');
  const accountant1 = opts.onlyFinance1 ? null : await staff('accountant');
  const founder = await staff('founder');
  rolesOf.set(tenantId, {
    finance: finance2 === null ? [finance1] : [finance1, finance2],
    accountant: accountant1 === null ? [] : [accountant1],
    founder: [founder],
  });
  const w = { scope, finance1, finance2, accountant1, founder };
  await publishWorkflow(w);
  as(w, finance1);
  return w;
}

/** Publishes v1 of the gl_config_change workflow for the world's tenant, as the founder through the admin service. */
async function publishWorkflow(w: World): Promise<void> {
  as(w, w.founder, 'founder');
  const clock = () => new Date();
  await new ApprovalsAdminService(db, audit, caller, clock).createWorkflow({
    key: GL_CONFIG_CHANGE_DOCUMENT_TYPE,
    name: 'Chart of accounts change',
    spec: GL_CONFIG_CHANGE_WORKFLOW_SPEC,
  });
  await new ApprovalsAdminService(db, audit, asSecondPerson(caller), clock).publish(
    GL_CONFIG_CHANGE_DOCUMENT_TYPE,
    1,
    SKIP_LIVE_PUBLISHER_CHECK,
  );
}

/** Moves the books forward (the guard refuses moving back). Live needs who opened them. */
async function setBooks(
  w: World,
  state: 'setup' | 'trial' | 'live',
  generation = 1,
): Promise<void> {
  const live = state === 'live';
  await asSystem(w, (c) =>
    c.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, current_generation)
     VALUES ($1, $2, $3, CASE WHEN $4 THEN now() END, CASE WHEN $4 THEN $5::uuid END, $6)
     ON CONFLICT (tenant_id, organization_id) DO UPDATE
       SET state = EXCLUDED.state, opened_at = EXCLUDED.opened_at, opened_by = EXCLUDED.opened_by`,
      [w.scope.tenantId, w.scope.organizationId, state, live, w.finance1, generation],
    ),
  );
}

/** Runs `work` in one owner transaction with the session settings the audit trigger reads. */
async function asSystem(w: World, work: (c: PoolClient) => Promise<unknown>): Promise<void> {
  const c = await ownerPool.connect();
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': w.scope.tenantId,
      'bos.organization_id': w.scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:gl-accounts-test',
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

/** One balanced journal (an event, a header, two lines) against `accountId` and `otherId`, as the owner. */
async function postLine(w: World, accountId: string, otherId: string): Promise<void> {
  const c = await ownerPool.connect();
  const { tenantId, organizationId } = w.scope;
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': tenantId,
      'bos.organization_id': organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:gl-accounts-test',
      'bos.correlation_id': randomUUID(),
    })) {
      await c.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    const sourceId = randomUUID();
    const event = await c.query<{ id: string }>(
      `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event)
       VALUES ($1, $2, 'tax_invoice', $3, 'invoice_issued') RETURNING id`,
      [tenantId, organizationId, sourceId],
    );
    const journal = await c.query<{ id: string }>(
      `INSERT INTO app.journals (tenant_id, organization_id, generation, posting_event_id, revision,
         accounting_date, document_date, journal_type, source_type, source_id, total_npr)
       VALUES ($1, $2, 1, $3, 1, '2026-11-09', '2026-11-09', 'system', 'tax_invoice', $4, 100.00) RETURNING id`,
      [tenantId, organizationId, event.rows[0]!.id, sourceId],
    );
    const lines: [string, string, string][] = [
      [accountId, '100.00', '0'],
      [otherId, '0', '100.00'],
    ];
    for (const [i, [glAccountId, debit, credit]] of lines.entries()) {
      await c.query(
        `INSERT INTO app.journal_lines (tenant_id, organization_id, journal_id, line_no, gl_account_id, debit_npr,
           credit_npr, currency, amount, fx_rate, accounting_date, generation)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'NPR', 100.00, 1, '2026-11-09', 1)`,
        [tenantId, organizationId, journal.rows[0]!.id, i + 1, glAccountId, debit, credit],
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

/** A fake Express response that records the status the controller sets. */
function response(): Response & { code: number } {
  const res = {
    code: 200,
    headers: {} as Record<string, string>,
    status(code: number) {
      res.code = code;
      return res;
    },
    setHeader(name: string, value: string) {
      res.headers[name.toLowerCase()] = value;
      return res;
    },
  };
  return res as unknown as Response & { code: number };
}

const key = () => randomUUID();

function account(over: Partial<CreateGlAccountBody> = {}): CreateGlAccountBody {
  return {
    code: `A${randomUUID().slice(0, 6)}`,
    name: 'Test account',
    type: 'asset',
    parentId: null,
    isPostable: true,
    isControl: false,
    currency: null,
    cashFlowTag: null,
    effectiveFrom: '2026-01-01',
    ...over,
  };
}

/** Creates an account in setup books through the controller; returns it. */
async function create(over: Partial<CreateGlAccountBody> = {}): Promise<GlAccountDto> {
  const res = response();
  const created = await controller.create(key(), account(over), res);
  expect(res.code).toBe(201);
  return created as GlAccountDto;
}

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
  e.getResponse() as { code?: string; message?: string; reason?: string };

async function auditCount(w: World, action: string, entityId?: string): Promise<number> {
  const { rows } = await ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit.audit_events
      WHERE tenant_id = $1 AND action = $2 AND ($3::text IS NULL OR entity_id = $3::text)`,
    [w.scope.tenantId, action, entityId ?? null],
  );
  return rows[0]!.n;
}

async function count(w: World, table: string): Promise<number> {
  const { rows } = await ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app.${table} WHERE tenant_id = $1 AND organization_id = $2`,
    [w.scope.tenantId, w.scope.organizationId],
  );
  return rows[0]!.n;
}

async function changeRow(id: string) {
  const { rows } = await ownerPool.query<{
    status: string;
    applied_at: Date | null;
    approval_request_id: string;
  }>('SELECT status, applied_at, approval_request_id FROM app.gl_config_changes WHERE id = $1', [
    id,
  ]);
  return rows[0]!;
}

/** The decision of `userId` on `requestId` through the real ApprovalsService. */
async function decide(
  w: World,
  userId: string,
  requestId: string,
  action: 'approve' | 'reject',
): Promise<void> {
  as(w, userId);
  const { rows } = await ownerPool.query<{ version: number }>(
    'SELECT version FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  const expectedVersion = rows[0]!.version;
  await approvals.act(
    requestId,
    action === 'approve'
      ? { action, expectedVersion }
      : { action, comment: 'Not this account', expectedVersion },
    randomUUID(),
  );
}

/** finance1 asks for account 1500 in trial books; returns the stored change. */
async function pendingCreate(w: World): Promise<GlConfigChangeDto> {
  await setBooks(w, 'trial');
  as(w, w.finance1);
  const res = response();
  const change = await controller.create(
    key(),
    account({ code: '1500', name: 'Fixed assets', isPostable: false }),
    res,
  );
  expect(res.code).toBe(202);
  return change as GlConfigChangeDto;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  // The no-RLS test role: the services read outside a request here, where row-level security shows no row (X-T06).
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 10 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  audit = new AuditService(db);
  approvals = new ApprovalsService(db, audit, notify, directory, caller, () => new Date());
  const registry = new GlLinkOwnerRegistry();
  registerAsBuiltLinkOwners(registry);
  const moduleRef = await Test.createTestingModule({
    controllers: [GlAccountsController],
    providers: [
      GlAccountsService,
      GlAccountMapService,
      GlConfigChangesService,
      { provide: DB, useValue: db },
      { provide: GlAccountsCaller, useValue: caller },
      { provide: AuditService, useValue: audit },
      { provide: NotifyService, useValue: notify },
      { provide: ApprovalsService, useValue: approvals },
      { provide: GlLinkOwnerRegistry, useValue: registry },
    ],
  }).compile();
  approvals.registerSubject(new GlConfigChangeSubject(moduleRef.get(GlConfigChangesService)));
  controller = moduleRef.get(GlAccountsController);
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('accounts in setup apply at once', () => {
  it('creates an account at once while the books are in setup and records gl.account.created', async () => {
    const w = await newWorld();
    const res = response();
    const created = (await controller.create(
      key(),
      account({ code: '1000', name: 'Cash and bank', isPostable: false }),
      res,
    )) as GlAccountDto;
    expect(res.code).toBe(201);
    expect(created).toMatchObject({
      code: '1000',
      name: 'Cash and bank',
      type: 'asset',
      normalSide: 'debit',
      version: 1,
      isPostable: false,
      isExample: false,
      depth: 0,
      hasLines: false,
      roles: [],
      balanceNpr: '0.00',
    });
    expect(await auditCount(w, 'gl.account.created', created.id)).toBe(1);
  });

  it('refuses a code another account already uses, ignoring case', async () => {
    const w = await newWorld();
    await create({ code: 'ABC' });
    const taken = await httpErrorOf(() =>
      controller.create(key(), account({ code: 'abc' }), response()),
    );
    expect(taken.getStatus()).toBe(409);
    expect(bodyOf(taken)).toMatchObject({
      code: 'gl_account_code_taken',
      message: 'Account code abc is already used',
    });
    expect(await count(w, 'gl_accounts')).toBe(1);

    await newWorld();
    await expect(create({ code: 'ABC' })).resolves.toMatchObject({ code: 'ABC' });
  });

  it.each([
    ['postable', async () => (await create({ isPostable: true })).id],
    ['of another type', async () => (await create({ type: 'income', isPostable: false })).id],
    ['not in the entity', () => Promise.resolve(randomUUID())],
  ])(
    'refuses a parent that is postable, of another type or not in the entity (%s)',
    async (_, parent) => {
      await newWorld();
      const parentId = await parent();
      const refused = await httpErrorOf(() =>
        controller.create(key(), account({ parentId }), response()),
      );
      expect(refused.getStatus()).toBe(422);
      expect(bodyOf(refused)).toMatchObject({
        code: 'gl_account_parent_invalid',
        message: 'The parent must be a non-postable asset account',
      });
    },
  );

  it('protects current and future role assignments, but permits retirement of a past-only account', async () => {
    const w = await newWorld();
    const past = await create({ effectiveFrom: '2000-01-01' });
    const current = await create({ effectiveFrom: '2000-01-01' });
    const future = await create({ effectiveFrom: '2000-01-01' });
    const later = await create({ effectiveFrom: '2000-01-01' });
    const now = Date.now();
    const date = (days: number) => kathmanduDateString(new Date(now + days * 86400000));
    const roles = [past, current, future, later].map((a, i) => ({
      roleKey: 'ar_control',
      glAccountId: a.id,
      effectiveFrom: date([-2, 0, 1, 2][i]!),
    }));
    await controller.setRoles(key(), { roles }, response());
    for (const target of [current, future, later]) {
      const retirement = await httpErrorOf(() =>
        controller.retire(
          target.id,
          key(),
          { expectedVersion: 1, effectiveTo: date(3) },
          response(),
        ),
      );
      expect(bodyOf(retirement)).toMatchObject({ code: 'gl_account_in_use' });
      const heading = await httpErrorOf(() =>
        controller.update(
          target.id,
          key(),
          { expectedVersion: 1, account: { isPostable: false } },
          response(),
        ),
      );
      expect(bodyOf(heading)).toMatchObject({ code: 'gl_role_account_not_postable' });
    }
    expect(
      await controller.retire(
        past.id,
        key(),
        { expectedVersion: 1, effectiveTo: date(0) },
        response(),
      ),
    ).toMatchObject({ status: 'retired' });
    expect(await count(w, 'gl_account_roles')).toBe(4);
  });

  it('rolls up every ancestor and refuses a cycle beyond fifty levels', async () => {
    const w = await newWorld();
    await setBooks(w, 'setup');
    const root = await create({ code: '1000', isPostable: false });
    let parent = root.id;
    await asSystem(w, async (c) => {
      for (let i = 1; i <= 52; i += 1) {
        const id = randomUUID();
        await c.query(
          `INSERT INTO app.gl_accounts (id, tenant_id, organization_id, code, name, type, normal_side, parent_id, is_postable, effective_from)
           VALUES ($1,$2,$3,$4,'Heading','asset','debit',$5,false,'2026-01-01')`,
          [id, w.scope.tenantId, w.scope.organizationId, `D${i}`, parent],
        );
        parent = id;
      }
    });
    const leaf = await create({ code: 'LEAF', parentId: parent });
    const other = await create();
    await postLine(w, leaf.id, other.id);
    const listed = await controller.list({});
    expect(listed.find((a) => a.id === root.id)?.balanceNpr).toBe('100.00');
    expect(listed.find((a) => a.id === leaf.id)?.depth).toBe(53);
    const refused = await httpErrorOf(() =>
      controller.update(
        root.id,
        key(),
        { expectedVersion: 1, account: { parentId: parent } },
        response(),
      ),
    );
    expect(bodyOf(refused)).toMatchObject({ code: 'gl_account_parent_invalid' });
  });

  it('retires an unused account and refuses one a role, a link or a child uses', async () => {
    const w = await newWorld();
    const a = await create();
    const b = await create();
    const c = await create({ isPostable: false });
    await create({ parentId: c.id });
    const d = await create();
    await controller.setRoles(
      key(),
      { roles: [{ roleKey: 'ar_control', glAccountId: a.id, effectiveFrom: '2026-01-01' }] },
      response(),
    );
    const expense = await createExpenseAccount(appPool, w.scope);
    await controller.setLinks(
      key(),
      {
        links: [
          {
            ownerType: 'expense_account',
            ownerId: expense.id,
            purpose: 'expense',
            glAccountId: b.id,
          },
        ],
      },
      response(),
    );

    for (const [target, what] of [
      [a, 'an account role'],
      [b, 'a link'],
      [c, 'a child account'],
    ] as const) {
      const refused = await httpErrorOf(() =>
        controller.retire(
          target.id,
          key(),
          { expectedVersion: 1, effectiveTo: '2026-12-31' },
          response(),
        ),
      );
      expect(refused.getStatus(), what).toBe(409);
      expect(bodyOf(refused)).toMatchObject({
        code: 'gl_account_in_use',
        message: `Account ${target.code} is still used by ${what}`,
      });
    }

    const res = response();
    const retired = (await controller.retire(
      d.id,
      key(),
      { expectedVersion: 1, effectiveTo: '2026-12-31' },
      res,
    )) as GlAccountDto;
    expect(res.code).toBe(200);
    expect(retired).toMatchObject({ status: 'retired', effectiveTo: '2026-12-31', version: 2 });
    expect(retired.retiredAt).not.toBeNull();
  });
});

describe('template', () => {
  it('loads the default chart once, marks every row as an example, links bank and expense accounts and sets the roles', async () => {
    const w = await newWorld();
    for (const name of ['Nabil current', 'Everest savings']) {
      await createCompanyBankAccount(appPool, { ...w.scope, name });
    }
    for (const code of ['EX-1', 'EX-2']) await createExpenseAccount(appPool, { ...w.scope, code });
    await createExpenseAccount(appPool, { ...w.scope, code: 'EX-3', status: 'retired' });

    const res = response();
    const loaded = (await controller.loadTemplate(
      key(),
      { template: 'default' },
      res,
    )) as GlAccountDto[];
    expect(res.code).toBe(201);
    expect(loaded).toHaveLength(DEFAULT_CHART.length + 4);
    expect(DEFAULT_CHART).toHaveLength(42);
    expect(loaded.every((a) => a.isExample)).toBe(true);
    expect(loaded.filter((a) => a.code.startsWith('101')).map((a) => a.name)).toEqual([
      'Everest savings',
      'Nabil current',
    ]);
    expect(loaded.find((a) => a.code === '6100')?.name).toMatch(/^EX-1 /);

    const { rows: links } = await ownerPool.query<{ owner_type: string; purpose: string }>(
      `SELECT owner_type, purpose FROM app.gl_account_links WHERE tenant_id = $1 ORDER BY owner_type`,
      [w.scope.tenantId],
    );
    expect(links).toEqual([
      { owner_type: 'company_bank_account', purpose: 'bank' },
      { owner_type: 'company_bank_account', purpose: 'bank' },
      { owner_type: 'expense_account', purpose: 'expense' },
      { owner_type: 'expense_account', purpose: 'expense' },
    ]);
    const withRole = DEFAULT_CHART.filter((row) => row.role !== null);
    expect(await count(w, 'gl_account_roles')).toBe(withRole.length);
    const roles = await controller.listRoles();
    for (const row of withRole) {
      expect(roles.find((r) => r.roleKey === row.role)?.account?.code, row.role!).toBe(row.code);
    }

    const again = await httpErrorOf(() =>
      controller.loadTemplate(key(), { template: 'default' }, response()),
    );
    expect(again.getStatus()).toBe(409);
    expect(bodyOf(again)).toMatchObject({
      code: 'gl_chart_not_empty',
      message: 'The chart already has accounts',
    });
    expect(await auditCount(w, 'gl.account.template_loaded', w.scope.organizationId)).toBe(1);
  });
});

describe('frozen and control rules', () => {
  it('keeps postable and control fixed once the account has a journal line', async () => {
    const w = await newWorld();
    await setBooks(w, 'setup');
    const a = await create({ effectiveFrom: '2026-01-01' });
    const other = await create({ effectiveFrom: '2026-01-01' });
    await postLine(w, a.id, other.id);

    for (const change of [{ isControl: true }, { isPostable: false }]) {
      const refused = await httpErrorOf(() =>
        controller.update(a.id, key(), { expectedVersion: 1, account: change }, response()),
      );
      expect(refused.getStatus()).toBe(409);
      expect(bodyOf(refused)).toMatchObject({
        code: 'gl_account_has_lines',
        message:
          'This account already has journal lines, so it cannot change whether it is postable or a control account',
      });
    }
    const res = response();
    const renamed = (await controller.update(
      a.id,
      key(),
      {
        expectedVersion: 1,
        account: { name: 'Cash at Nabil', isPostable: true, isControl: false },
      },
      res,
    )) as GlAccountDto;
    expect(res.code).toBe(200);
    expect(renamed).toMatchObject({
      name: 'Cash at Nabil',
      version: 2,
      hasLines: true,
      balanceNpr: '100.00',
    });
  });

  it('refuses a control account that is not postable', async () => {
    await newWorld();
    const created = await httpErrorOf(() =>
      controller.create(key(), account({ isControl: true, isPostable: false }), response()),
    );
    expect(created.getStatus()).toBe(400);

    const heading = await create({ isPostable: false });
    const updated = await httpErrorOf(() =>
      controller.update(
        heading.id,
        key(),
        { expectedVersion: 1, account: { isControl: true } },
        response(),
      ),
    );
    expect(updated.getStatus()).toBe(400);
    expect(bodyOf(updated)).toMatchObject({ message: 'A control account must be postable' });
  });
});

describe('roles and links', () => {
  it("sets a role only to a postable account of the role's type and lists the latest", async () => {
    await newWorld();
    const expense = await create({ type: 'expense' });
    const heading = await create({ code: '1100', isPostable: false });
    const receivables = await create({ code: '1110', name: 'Trade receivables' });
    const set = (glAccountId: string, effectiveFrom = '2026-01-01') =>
      controller.setRoles(
        key(),
        { roles: [{ roleKey: 'ar_control', glAccountId, effectiveFrom }] },
        response(),
      );

    const mismatch = await httpErrorOf(() => set(expense.id));
    expect(mismatch.getStatus()).toBe(422);
    expect(bodyOf(mismatch)).toMatchObject({
      code: 'gl_role_account_type_mismatch',
      message: 'Trade receivables needs a asset account',
    });
    const notPostable = await httpErrorOf(() => set(heading.id));
    expect(notPostable.getStatus()).toBe(422);
    expect(bodyOf(notPostable)).toMatchObject({
      code: 'gl_role_account_not_postable',
      message: 'Account 1100 is not postable',
    });

    await set(receivables.id);
    const first = (await controller.listRoles()).find((r) => r.roleKey === 'ar_control');
    expect(first).toMatchObject({
      account: { id: receivables.id, code: '1110', name: 'Trade receivables' },
      effectiveFrom: '2026-01-01',
      required: true,
    });
    expect(await controller.listRoles()).toHaveLength(32);

    const later = await create({ code: '1111', name: 'Trade receivables, new' });
    await set(later.id, '2026-07-01');
    const latest = (await controller.listRoles()).find((r) => r.roleKey === 'ar_control');
    expect(latest).toMatchObject({ account: { code: '1111' }, effectiveFrom: '2026-07-01' });
    const accountsNow = await controller.list({});
    expect(accountsNow.find((a) => a.code === '1111')?.roles).toEqual(['ar_control']);
    expect(accountsNow.find((a) => a.code === '1110')?.roles).toEqual([]);
  });

  it('rejects conflicting assignments for one role and effective date without writing either', async () => {
    await newWorld();
    const first = await create({ code: '1110' });
    const second = await create({ code: '1111' });
    const assignments = [first, second].map((account) => ({
      roleKey: 'ar_control',
      glAccountId: account.id,
      effectiveFrom: '2026-01-01',
    }));
    const error = await httpErrorOf(() =>
      controller.setRoles(key(), { roles: assignments }, response()),
    );
    expect(error.getStatus()).toBe(409);
    expect(
      (await controller.listRoles()).find((role) => role.roleKey === 'ar_control')?.account,
    ).toBeNull();
    await controller.setRoles(key(), { roles: [assignments[0], assignments[0]] }, response());
    expect(
      (await controller.listRoles()).find((role) => role.roleKey === 'ar_control')?.account?.id,
    ).toBe(first.id);
  });

  it('links an expense account, removes the link with null, and refuses an unknown purpose or owner', async () => {
    const w = await newWorld();
    const e = await createExpenseAccount(appPool, { ...w.scope, code: 'TRV', name: 'Travel' });
    const a = await create({ type: 'expense', code: '6100' });
    const link = (over: Record<string, unknown> = {}) =>
      controller.setLinks(
        key(),
        {
          links: [
            {
              ownerType: 'expense_account',
              ownerId: e.id,
              purpose: 'expense',
              glAccountId: a.id,
              ...over,
            },
          ],
        },
        response(),
      );

    const res = response();
    await controller.setLinks(
      key(),
      {
        links: [
          { ownerType: 'expense_account', ownerId: e.id, purpose: 'expense', glAccountId: a.id },
        ],
      },
      res,
    );
    expect(res.code).toBe(200);
    expect(await controller.listLinks({})).toEqual([
      {
        ownerType: 'expense_account',
        ownerId: e.id,
        ownerLabel: 'TRV Travel',
        purpose: 'expense',
        account: { id: a.id, code: '6100', name: 'Test account' },
      },
    ]);
    const owners = await controller.listLinkOwners();
    expect(owners.find((o) => o.ownerType === 'expense_account')?.rows).toEqual([
      { ownerId: e.id, label: 'TRV Travel', active: true },
    ]);
    expect(owners.some((o) => o.ownerType === 'gl_account')).toBe(false);

    await link({ glAccountId: null });
    expect(await controller.listLinks({})).toEqual([]);

    const purpose = await httpErrorOf(() => link({ purpose: 'bank' }));
    expect(purpose.getStatus()).toBe(422);
    expect(bodyOf(purpose)).toMatchObject({
      code: 'gl_link_purpose_invalid',
      message: 'bank is not a purpose of expense_account',
    });
    const owner = await httpErrorOf(() => link({ ownerId: randomUUID() }));
    expect(owner.getStatus()).toBe(404);
    const noSource = await httpErrorOf(() =>
      link({ ownerType: 'catalog_category', purpose: 'inventory' }),
    );
    expect(noSource.getStatus()).toBe(422);
    expect(bodyOf(noSource)).toMatchObject({
      code: 'gl_link_purpose_invalid',
      message: 'Item category rows cannot be linked yet',
    });
  });
});

describe('changes wait for a second person', () => {
  it('stores a change and applies it when another Finance person approves', async () => {
    const w = await newWorld();
    notify.notifyUser.mockClear();
    const change = await pendingCreate(w);
    expect(change).toMatchObject({
      kind: 'account_create',
      status: 'pending_approval',
      summary: 'Add account 1500 Fixed assets',
      requestedBy: w.finance1,
      appliedAt: null,
      version: 1,
    });
    expect(change.approvalRequestId).not.toBeNull();
    expect(await count(w, 'gl_accounts')).toBe(0);
    expect(await auditCount(w, 'gl.config_change.requested', change.id)).toBe(1);
    const listed = await controller.listChanges({ status: 'pending_approval' }, response());
    expect(listed.map((c) => c.id)).toEqual([change.id]);

    await decide(w, w.finance2!, change.approvalRequestId!, 'approve');
    expect(await count(w, 'gl_accounts')).toBe(1);
    const row = await changeRow(change.id);
    expect(row.status).toBe('applied');
    expect(row.applied_at).not.toBeNull();
    expect(await auditCount(w, 'gl.config_change.applied', change.id)).toBe(1);
    const notices = notify.notifyUser.mock.calls
      .map((call) => (call as unknown[])[1] as { userId: string; title: string; dedupeKey: string })
      .filter((n) => n.dedupeKey === `gl.config_change:${change.id}:decided`);
    expect(notices).toEqual([
      expect.objectContaining({
        userId: w.finance1,
        title: 'Chart change approved',
        link: '/accounting/accounts',
      }),
    ]);
  });

  it('freezes account and owner names in the approval snapshot and returns readable references', async () => {
    const w = await newWorld();
    const a = await create({ code: '6100', name: 'Travel expense', type: 'expense' });
    const expense = await createExpenseAccount(appPool, {
      ...w.scope,
      code: 'TRV',
      name: 'Travel',
    });
    await setBooks(w, 'trial');
    const res = response();
    const change = (await controller.setLinks(
      key(),
      {
        links: [
          {
            ownerType: 'expense_account',
            ownerId: expense.id,
            purpose: 'expense',
            glAccountId: a.id,
          },
        ],
      },
      res,
    )) as GlConfigChangeDto;
    expect(res.code).toBe(202);
    const references = [
      { id: a.id, name: '6100 Travel expense' },
      { id: expense.id, name: 'TRV Travel' },
    ];
    as(w, w.finance2!);
    const approval = await approvals.get(change.approvalRequestId!);
    expect(approval.snapshot).toMatchObject({
      kind: 'links_set',
      payload: change.payload,
    });
    expect(approval.snapshot).toHaveProperty('references', expect.arrayContaining(references));
    expect(approval.references).toEqual(expect.arrayContaining(references));
    await asSystem(w, (c) =>
      c.query('UPDATE app.gl_accounts SET name = $1 WHERE id = $2', ['Renamed', a.id]),
    );
    expect((await approvals.get(change.approvalRequestId!)).references).toEqual(
      expect.arrayContaining(references),
    );
  });

  it('does not let the requester approve their own change', async () => {
    const w = await newWorld();
    const change = await pendingCreate(w);
    const refused = await httpErrorOf(() =>
      decide(w, w.finance1, change.approvalRequestId!, 'approve'),
    );
    expect(refused.getStatus()).toBe(403);
    expect((await changeRow(change.id)).status).toBe('pending_approval');
    expect(await count(w, 'gl_accounts')).toBe(0);
  });

  it('rejects a change without applying it', async () => {
    const w = await newWorld();
    notify.notifyUser.mockClear();
    const change = await pendingCreate(w);
    await decide(w, w.finance2!, change.approvalRequestId!, 'reject');
    expect((await changeRow(change.id)).status).toBe('rejected');
    expect(await count(w, 'gl_accounts')).toBe(0);
    const titles = notify.notifyUser.mock.calls
      .map((call) => (call as unknown[])[1] as { title: string; dedupeKey: string })
      .filter((n) => n.dedupeKey === `gl.config_change:${change.id}:decided`)
      .map((n) => n.title);
    expect(titles).toEqual(['Chart change rejected']);
  });

  it('lets only the requester withdraw a pending change', async () => {
    const w = await newWorld();
    const change = await pendingCreate(w);
    as(w, w.finance2!);
    const refused = await httpErrorOf(() =>
      controller.withdraw(change.id, key(), { expectedVersion: 1 }),
    );
    expect(refused.getStatus()).toBe(403);
    expect(bodyOf(refused)).toMatchObject({ code: 'forbidden', reason: 'not_requester' });

    as(w, w.finance1);
    const withdrawn = await controller.withdraw(change.id, key(), { expectedVersion: 1 });
    expect(withdrawn).toMatchObject({ status: 'withdrawn', version: 2 });
    const { rows } = await ownerPool.query<{ status: string }>(
      'SELECT status FROM app.approval_requests WHERE id = $1',
      [change.approvalRequestId],
    );
    expect(rows[0]?.status).toBe('cancelled');
  });

  it('refuses a change no other person can approve and writes nothing', async () => {
    const w = await newWorld({ onlyFinance1: true });
    await setBooks(w, 'live');
    as(w, w.finance1);
    const replayKey = key();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const refused = await httpErrorOf(() =>
        controller.create(replayKey, account({ code: '1500' }), response()),
      );
      expect(refused.getStatus()).toBe(422);
      expect(bodyOf(refused)).toMatchObject({
        code: 'NO_ELIGIBLE_APPROVER',
        message: 'This change cannot be sent for approval: no other Finance person can approve it',
      });
    }
    expect(await count(w, 'gl_config_changes')).toBe(0);
    expect(await count(w, 'gl_accounts')).toBe(0);
    const { rows } = await ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.idempotency_keys WHERE tenant_id = $1 AND command = 'gl_account.create'`,
      [w.scope.tenantId],
    );
    expect(rows[0]!.n).toBe(0);
  });
});

describe('export', () => {
  it('POST export returns the filtered chart and records one audit row', async () => {
    const w = await newWorld();
    await create({ code: '1000', isPostable: false });
    await create({ code: '1001' });
    expect(await controller.export({ postable: 'true' })).toHaveLength(1);
    expect(await auditCount(w, 'gl.account.exported', w.scope.organizationId)).toBe(1);
    expect(await controller.list({})).toHaveLength(2);
    expect(await auditCount(w, 'gl.account.exported')).toBe(1);
  });

  it('GET is read-only and refuses the old export query flag', async () => {
    const w = await newWorld();
    await create({ code: '1000', isPostable: false });
    await create({ code: '1001' });
    expect(await controller.list({})).toHaveLength(2);
    expect(await auditCount(w, 'gl.account.exported')).toBe(0);
    const error = await httpErrorOf(() => controller.list({ export: '1' }));
    expect(error.getStatus()).toBe(400);
    expect(await auditCount(w, 'gl.account.exported')).toBe(0);
  });
});
