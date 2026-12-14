// The posting rules module (P7 unit F06) on a real, migrated postgres (Testcontainers, needs Docker): create a draft
// rule set, save its rules, submit it (at once in setup books, through the gl_rule_set approval otherwise) and the
// posting preview route. Real: migrations as bos_owner, queries as bos_app, GlRulesController and GlRulesService with
// its subject, the real ApprovalsService with the gl_rule_set workflow published through ApprovalsAdminService,
// PostingPreviewService, LedgerService and AuditService. Faked: notify, the role directory, the request caller.
// Run: pnpm --filter @bos/api exec vitest run src/modules/gl/rules/gl-rules.integration.test.ts
//
// Each test uses its own tenant (one draft per entity, and the approver counts differ).
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  GL_RULE_SET_DOCUMENT_TYPE,
  type Permission,
  type PostingComponent,
  type PostingEventV2,
  type PostingRuleInput,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  approvalRequests,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  postingEvents,
  postingRules,
  postingRuleSets,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { type Actor, systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerService } from '../../ledger/ledger.service';
import { JournalBuilder } from '../engine/journal-builder';
import { PostingLoaderRegistry } from '../engine/posting-loader.registry';
import { PostingPreviewService } from '../engine/posting-preview.service';
import { postingRuleTemplate } from '../templates/default-rules';
import { GlRuleSetSubject } from './gl-rule-set.subject';
import { GlRulesController } from './gl-rules.controller';
import { GL_RULE_SET_WORKFLOW_SPEC } from './gl-rules.rules';
import { GlRulesService } from './gl-rules.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/** The first Finance event type that is not as-built and has at least two components. */
const TEST_EVENT = 'finance.vendor_credit_note.posted';
const C1 = 'expense';
const C2 = 'grni_clearing';
const C3 = 'vat_input';
const DATE = '2026-08-17';

type RoleKeyOf = NonNullable<PostingRuleInput['roleKey']>;

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let approvals: ApprovalsService;
let controller: GlRulesController;
let audit: AuditService;
const ledger = new LedgerService();
const seed = systemActor('gl-rules-test');

interface World {
  scope: TxScope;
  user: Actor;
  finance: string[];
  founder: string;
  customer: string;
  openItem: string;
}

// ------------------------------------------------------------------------------------------ request caller

const current: { world: World | null; userId: string; role: RoleKey } = {
  world: null,
  userId: '',
  role: 'finance',
};
/** The caller becomes this user of the world, with the default grants of the role. */
function as(w: World, userId: string, role: RoleKey): void {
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
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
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

const seedTx = <T>(w: { scope: TxScope }, fn: Parameters<typeof withTx<T>>[3]): Promise<T> =>
  withTx(db, w.scope, seed, fn);

async function seedBooks(
  w: { scope: TxScope },
  state: 'setup' | 'trial' = 'trial',
  generation = 1,
): Promise<void> {
  await seedTx(w, (tx) =>
    tx.execute(sql`
      INSERT INTO app.gl_books (tenant_id, organization_id, state, current_generation)
      VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${state}, ${generation})`),
  );
}

async function insertAccount(
  w: { scope: TxScope },
  code: string,
  type: 'asset' | 'income' | 'liability',
  normalSide: 'debit' | 'credit',
  isControl = false,
): Promise<string> {
  const { rows } = await seedTx(w, (tx) =>
    tx.execute<{ id: string }>(sql`
      INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, is_control,
        effective_from)
      VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${code}, ${`Account ${code}`}, ${type},
        ${normalSide}, ${isControl}, '2000-01-01')
      RETURNING id`),
  );
  return rows[0]!.id;
}

/** Accounts 1100 AR control, 4000 Revenue, 2200 VAT output and their roles (the rules below name these roles). */
async function seedAccounts(w: { scope: TxScope }): Promise<void> {
  const accounts: [string, string, 'asset' | 'income' | 'liability', 'debit' | 'credit'][] = [
    ['ar_control', '1100', 'asset', 'debit'],
    ['revenue_services', '4000', 'income', 'credit'],
    ['vat_output', '2200', 'liability', 'credit'],
  ];
  for (const [roleKey, code, type, side] of accounts) {
    const id = await insertAccount(w, code, type, side, roleKey === 'ar_control');
    await seedTx(w, (tx) =>
      tx.execute(sql`
        INSERT INTO app.gl_account_roles (tenant_id, organization_id, role_key, gl_account_id, effective_from)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${roleKey}, ${id}, '2000-01-01')`),
    );
  }
}

type RuleSeed = Omit<
  typeof postingRules.$inferInsert,
  'tenantId' | 'organizationId' | 'ruleSetId' | 'eventType' | 'accountSource'
> & { eventType?: string; accountSource?: 'role' | 'link' | 'fixed' };

const roleRule = (
  componentKey: string,
  lineNo: number,
  side: 'debit' | 'credit',
  roleKey: string,
): RuleSeed => ({ componentKey, lineNo, side, roleKey });

/** The test event's rules: c1 debit ar_control, c2 credit revenue_services, c3 credit vat_output. */
const STANDARD_RULES: RuleSeed[] = [
  { ...roleRule(C1, 1, 'debit', 'ar_control'), carryDimensions: ['party'] },
  roleRule(C2, 1, 'credit', 'revenue_services'),
  roleRule(C3, 1, 'credit', 'vat_output'),
];

/** Inserted as draft with its rules, then moved to `status` (the frozen trigger allows that order). */
async function seedRuleSet(
  w: World,
  rules: RuleSeed[],
  over: {
    status?: 'draft' | 'active' | 'retired';
    effectiveFrom?: string;
    isExample?: boolean;
  } = {},
): Promise<string> {
  const status = over.status ?? 'active';
  return seedTx(w, async (tx) => {
    const { rows } = await tx.execute<{ version: number }>(sql`
      SELECT coalesce(max(version), 0) + 1 AS version FROM app.posting_rule_sets
      WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}`);
    const [set] = await tx
      .insert(postingRuleSets)
      .values({
        ...w.scope,
        version: rows[0]!.version,
        isExample: over.isExample ?? false,
        createdBy: w.user.id,
      })
      .returning({ id: postingRuleSets.id });
    if (rules.length > 0) {
      await tx.insert(postingRules).values(
        rules.map((r) => ({
          ...w.scope,
          ruleSetId: set!.id,
          eventType: TEST_EVENT,
          accountSource: 'role' as const,
          ...r,
        })),
      );
    }
    if (status !== 'draft') {
      await tx
        .update(postingRuleSets)
        .set({ status, effectiveFrom: over.effectiveFrom ?? '2000-01-01', activatedAt: new Date() })
        .where(eq(postingRuleSets.id, set!.id));
    }
    return set!.id;
  });
}

/** A body rule for the save route. */
const input = (
  componentKey: string,
  lineNo: number,
  side: 'debit' | 'credit',
  roleKey: RoleKeyOf,
): PostingRuleInput => ({
  eventType: TEST_EVENT,
  componentKey,
  lineNo,
  side,
  accountSource: 'role',
  roleKey,
  carryDimensions: [],
});

/** A tenant with `finance` Finance users, one founder, a customer with an open item and (unless null) books. */
async function newWorld(
  opts: { books?: 'setup' | 'trial' | null; finance?: number } = {},
): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const scope = { tenantId, organizationId };
  const staff = async (roleKey: string) =>
    (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: [roleKey] })).userId;
  const finance: string[] = [];
  for (let i = 0; i < (opts.finance ?? 2); i += 1) finance.push(await staff('finance'));
  const founder = await staff('founder');
  rolesOf.set(tenantId, { finance, founder: [founder] });
  const user: Actor = {
    kind: 'user',
    id: finance[0]!,
    correlationId: `gl-rules-test:${randomUUID()}`,
  };
  const customer = (await createParty(appPool, { tenantId, organizationId, kind: 'customer' }))
    .partyId;
  const { item } = await withTx(db, scope, user, (tx) =>
    ledger.openItem(tx, scope, user, {
      side: 'receivable',
      direction: 'debit',
      partyId: customer,
      sourceType: 'tax_invoice',
      sourceId: randomUUID(),
      currency: 'NPR',
      amount: '113.00',
      amountNpr: '113.00',
      fxRate: '1',
      accountingDate: DATE,
      documentDate: DATE,
    }),
  );
  if (opts.books !== null) await seedBooks({ scope }, opts.books ?? 'trial');
  await seedAccounts({ scope });
  return { scope, user, finance, founder, customer, openItem: item.id };
}

/** Publishes v1 of the gl_rule_set workflow for the world's tenant, as the founder through the admin service. */
async function publishWorkflow(w: World): Promise<void> {
  as(w, w.founder, 'founder');
  const clock = () => new Date();
  await new ApprovalsAdminService(db, audit, caller, clock).createWorkflow({
    key: GL_RULE_SET_DOCUMENT_TYPE,
    name: 'Posting rules approval',
    spec: GL_RULE_SET_WORKFLOW_SPEC,
  });
  await new ApprovalsAdminService(db, audit, asSecondPerson(caller), clock).publish(
    GL_RULE_SET_DOCUMENT_TYPE,
    1,
    SKIP_LIVE_PUBLISHER_CHECK,
  );
}

function testEvent(w: World): PostingEventV2 {
  const components: PostingComponent[] = [
    { key: C1, amount: '113.00', amountNpr: '113.00', dims: { openItemId: w.openItem } },
    { key: C2, amount: '100.00', amountNpr: '100.00' },
    { key: C3, amount: '13.00', amountNpr: '13.00' },
  ];
  return {
    eventType: TEST_EVENT,
    sourceType: 'vendor_credit_note',
    sourceId: randomUUID(),
    accountingDate: DATE,
    documentDate: DATE,
    documentNumber: `VCN-${randomUUID().slice(0, 6)}`,
    currency: 'NPR',
    fxRate: '1',
    party: { kind: 'customer', id: w.customer },
    components,
  };
}

/** Records the event as a money command does (user actor, committed); returns the posting event id. */
async function recordV2(w: World, event: PostingEventV2): Promise<string> {
  const { event: row } = await withTx(db, w.scope, w.user, (tx) =>
    ledger.recordPosting(tx, w.scope, w.user, event),
  );
  return row.id;
}

async function setRow(w: World, id: string) {
  const [row] = await seedTx(w, (tx) =>
    tx.select().from(postingRuleSets).where(eq(postingRuleSets.id, id)),
  );
  return row!;
}

async function rulesOf(w: World, id: string) {
  return seedTx(w, (tx) =>
    tx
      .select()
      .from(postingRules)
      .where(and(eq(postingRules.tenantId, w.scope.tenantId), eq(postingRules.ruleSetId, id)))
      .orderBy(asc(postingRules.componentKey), asc(postingRules.lineNo)),
  );
}

interface RuleShapeInput {
  eventType: string;
  componentKey: string;
  lineNo: number;
  side: string;
  accountSource: string;
  roleKey?: string | null | undefined;
  linkPurpose?: string | null | undefined;
  glAccountId?: string | null | undefined;
  condition?: unknown;
  carryDimensions: readonly string[];
}
/** The fields a stored rule and a template input must share; shapes compared after sorting by them. */
const ruleShape = (r: RuleShapeInput): unknown[] => [
  r.eventType,
  r.componentKey,
  r.lineNo,
  r.side,
  r.accountSource,
  r.roleKey ?? null,
  r.linkPurpose ?? null,
  r.glAccountId ?? null,
  r.condition ?? null,
  [...r.carryDimensions],
];
const byRuleOrder = (a: RuleShapeInput, b: RuleShapeInput): number => {
  if (a.eventType !== b.eventType) return a.eventType < b.eventType ? -1 : 1;
  if (a.componentKey !== b.componentKey) return a.componentKey < b.componentKey ? -1 : 1;
  return a.lineNo - b.lineNo;
};

async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    `SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action LIKE 'gl.rule_set.%' ORDER BY action`,
    [entityId],
  );
  return rows.map((r) => r.action);
}

async function requestCount(w: World): Promise<number> {
  const { rows } = await ownerPool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM app.approval_requests WHERE tenant_id = $1',
    [w.scope.tenantId],
  );
  return rows[0]!.n;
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
  e.getResponse() as { code?: string; message?: string; details?: Record<string, string> };

const key = () => randomUUID();

/** The approval of `requestId`, decided by `userId` (a Finance user) through the real ApprovalsService. */
async function decide(
  w: World,
  userId: string,
  requestId: string,
  action: 'approve' | 'return',
): Promise<void> {
  as(w, userId, 'finance');
  const [req] = await seedTx(w, (tx) =>
    tx
      .select({ version: approvalRequests.version })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, requestId)),
  );
  const expectedVersion = req!.version;
  await approvals.act(
    requestId,
    action === 'approve'
      ? { action, expectedVersion }
      : { action, comment: 'Please change the rules', expectedVersion },
    randomUUID(),
  );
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
  const preview = new PostingPreviewService(new TenantRunner(db), new JournalBuilder());
  const service = new GlRulesService(
    db,
    caller,
    audit,
    approvals,
    preview,
    new PostingLoaderRegistry(),
  );
  approvals.registerSubject(new GlRuleSetSubject(service));
  controller = new GlRulesController(service);
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('create a draft rule set', () => {
  it('creates set 1 from the template as an example; refuses a second draft', async () => {
    const w = await newWorld();
    as(w, w.finance[0]!, 'finance');
    const created = await controller.create(key(), { from: 'template' });
    expect(created).toMatchObject({
      version: 1,
      status: 'draft',
      isExample: true,
      ruleCount: postingRuleTemplate().length,
      rowVersion: 1,
      createdBy: w.finance[0],
    });
    expect([...created.rules].sort(byRuleOrder).map(ruleShape)).toEqual(
      [...postingRuleTemplate()].sort(byRuleOrder).map(ruleShape),
    );
    expect(await auditActions(created.id)).toEqual(['gl.rule_set.created']);

    const refused = await httpErrorOf(() => controller.create(key(), { from: 'template' }));
    expect(refused.getStatus()).toBe(409);
    expect(bodyOf(refused)).toMatchObject({
      code: 'rule_set_draft_exists',
      message: 'A draft set of posting rules already exists',
    });
  });

  it('copies the active set; refuses when none is active', async () => {
    const w = await newWorld();
    as(w, w.finance[0]!, 'finance');
    const none = await httpErrorOf(() => controller.create(key(), { from: 'active' }));
    expect(none.getStatus()).toBe(409);
    expect(bodyOf(none)).toMatchObject({
      code: 'rule_set_no_active',
      message: 'There is no active set of posting rules to copy',
    });

    const active = await seedRuleSet(w, STANDARD_RULES);
    const copy = await controller.create(key(), { from: 'active' });
    expect(copy).toMatchObject({ version: 2, status: 'draft', isExample: false, ruleCount: 3 });
    expect(copy.id).not.toBe(active);
    const tuple = (r: {
      eventType: string;
      componentKey: string;
      lineNo: number;
      side: string;
      roleKey: string | null;
      carryDimensions: string[];
    }) => [r.eventType, r.componentKey, r.lineNo, r.side, r.roleKey, r.carryDimensions];
    expect(copy.rules.map(tuple)).toEqual((await rulesOf(w, active)).map(tuple));
  });
});

describe('save rules', () => {
  it('replaces every rule of the draft and raises the version', async () => {
    const w = await newWorld();
    as(w, w.finance[0]!, 'finance');
    const draft = await controller.create(key(), { from: 'template' });

    const saved = await controller.saveRules(draft.id, key(), {
      expectedVersion: 1,
      rules: [input(C1, 1, 'debit', 'ar_control'), input(C2, 1, 'credit', 'revenue_services')],
    });
    expect(saved).toMatchObject({ ruleCount: 2, rowVersion: 2 });
    expect(saved.rules.map((r) => r.componentKey)).toEqual([C1, C2]);
    expect(await rulesOf(w, draft.id)).toHaveLength(2);
    expect(await auditActions(draft.id)).toEqual([
      'gl.rule_set.created',
      'gl.rule_set.rules_saved',
    ]);

    const replaced = await controller.saveRules(draft.id, key(), {
      expectedVersion: 2,
      rules: [input(C3, 1, 'credit', 'vat_output')],
    });
    expect(replaced).toMatchObject({ ruleCount: 1, rowVersion: 3 });
    expect((await rulesOf(w, draft.id)).map((r) => r.componentKey)).toEqual([C3]);

    const stale = await httpErrorOf(() =>
      controller.saveRules(draft.id, key(), { expectedVersion: 1, rules: [] }),
    );
    expect(stale.getStatus()).toBe(409);
    expect(bodyOf(stale)).toMatchObject({
      code: 'conflict',
      message: 'This rule set changed since you opened it',
    });
    expect(await rulesOf(w, draft.id)).toHaveLength(1);
  });

  it('refuses invalid rules with one detail per bad rule', async () => {
    const w = await newWorld();
    as(w, w.finance[0]!, 'finance');
    const draft = await controller.create(key(), { from: 'template' });
    const before = [...(await rulesOf(w, draft.id))].sort(byRuleOrder).map(ruleShape);
    expect(before).toHaveLength(postingRuleTemplate().length);

    const refused = await httpErrorOf(() =>
      controller.saveRules(draft.id, key(), {
        expectedVersion: 1,
        rules: [
          { ...input(C1, 1, 'debit', 'ar_control'), eventType: 'finance.no_such_event' },
          { ...input(C2, 1, 'credit', 'revenue_services'), linkPurpose: 'bank' },
          input(C3, 1, 'credit', 'vat_output'),
        ],
      }),
    );
    expect(refused.getStatus()).toBe(422);
    expect(bodyOf(refused)).toEqual({
      code: 'rule_invalid',
      message: 'Some posting rules are not valid',
      details: {
        'rules.0': 'Unknown event type finance.no_such_event',
        'rules.1': 'A role rule names one account role and nothing else',
      },
    });
    expect((await setRow(w, draft.id)).rowVersion).toBe(1);
    expect([...(await rulesOf(w, draft.id))].sort(byRuleOrder).map(ruleShape)).toEqual(before);
  });
});

describe('submit and approve a rule set', () => {
  it('in setup books submit activates at once and retires the older set', async () => {
    const w = await newWorld({ books: null });
    const first = await seedRuleSet(w, STANDARD_RULES);
    const second = await seedRuleSet(w, STANDARD_RULES, { status: 'draft' });
    as(w, w.finance[0]!, 'finance');

    const submitted = await controller.submit(second, key(), {
      expectedVersion: 1,
      effectiveFrom: '2026-08-01',
    });
    expect(submitted).toMatchObject({
      id: second,
      status: 'active',
      effectiveFrom: '2026-08-01',
      rowVersion: 2,
    });
    expect(submitted.activatedAt).not.toBeNull();
    expect(submitted.submittedAt).not.toBeNull();
    const older = await setRow(w, first);
    expect(older.status).toBe('retired');
    expect(older.retiredAt).not.toBeNull();
    expect(await requestCount(w)).toBe(0);
    expect(await auditActions(second)).toEqual(['gl.rule_set.activated', 'gl.rule_set.submitted']);
  });

  it('in trial books submit waits for a second Finance person; the rules are frozen', async () => {
    const w = await newWorld();
    await publishWorkflow(w);
    const first = await seedRuleSet(w, STANDARD_RULES);
    const second = await seedRuleSet(w, STANDARD_RULES, { status: 'draft' });
    as(w, w.finance[0]!, 'finance');

    const submitted = await controller.submit(second, key(), {
      expectedVersion: 1,
      effectiveFrom: '2026-08-01',
    });
    expect(submitted).toMatchObject({
      status: 'pending_approval',
      effectiveFrom: '2026-08-01',
      rowVersion: 2,
      activatedAt: null,
    });
    expect(submitted.approvalRequestId).not.toBeNull();
    expect(submitted.submittedAt).not.toBeNull();
    expect((await setRow(w, first)).status).toBe('active');

    const refused = await httpErrorOf(() =>
      controller.saveRules(second, key(), { expectedVersion: 2, rules: [] }),
    );
    expect(refused.getStatus()).toBe(409);
    expect(bodyOf(refused)).toMatchObject({
      code: 'rule_set_not_draft',
      message: 'Rule set 2 is pending_approval; only a draft can change',
    });
    await expect(
      ownerPool.query(
        `INSERT INTO app.posting_rules (tenant_id, organization_id, rule_set_id, event_type, component_key,
           line_no, side, account_source, role_key)
         VALUES ($1, $2, $3, $4, $5, 1, 'credit', 'role', 'vat_output')`,
        [w.scope.tenantId, w.scope.organizationId, second, TEST_EVENT, C3],
      ),
    ).rejects.toThrow(/posting rules of rule set/);
  });

  it('approval activates the set; a return puts it back to draft', async () => {
    const w = await newWorld();
    await publishWorkflow(w);
    const first = await seedRuleSet(w, STANDARD_RULES);
    const second = await seedRuleSet(w, STANDARD_RULES, { status: 'draft' });
    const [submitter, approver] = w.finance as [string, string];

    as(w, submitter, 'finance');
    const pending = await controller.submit(second, key(), {
      expectedVersion: 1,
      effectiveFrom: '2026-08-01',
    });
    await decide(w, approver, pending.approvalRequestId!, 'approve');
    const activated = await setRow(w, second);
    expect(activated).toMatchObject({ status: 'active', effectiveFrom: '2026-08-01' });
    expect(activated.activatedAt).not.toBeNull();
    const retired = await setRow(w, first);
    expect(retired.status).toBe('retired');
    expect(retired.retiredAt).not.toBeNull();
    expect(await auditActions(second)).toEqual(['gl.rule_set.activated', 'gl.rule_set.submitted']);

    as(w, submitter, 'finance');
    const copy = await controller.create(key(), { from: 'active' });
    const resubmitted = await controller.submit(copy.id, key(), {
      expectedVersion: 1,
      effectiveFrom: '2026-09-01',
    });
    await decide(w, approver, resubmitted.approvalRequestId!, 'return');
    const returned = await setRow(w, copy.id);
    expect(returned).toMatchObject({
      status: 'draft',
      submittedAt: null,
      effectiveFrom: '2026-09-01',
      approvalRequestId: resubmitted.approvalRequestId,
    });
    expect((await setRow(w, second)).status).toBe('active');
    expect(await auditActions(copy.id)).toEqual([
      'gl.rule_set.created',
      'gl.rule_set.returned',
      'gl.rule_set.submitted',
    ]);
  });

  it('submit refuses rules that do not balance a stored event of that type', async () => {
    const w = await newWorld();
    await publishWorkflow(w);
    await recordV2(w, testEvent(w));
    // The VAT line on the debit side: debits 126.00 against credits 100.00.
    const draft = await seedRuleSet(
      w,
      [
        roleRule(C1, 1, 'debit', 'ar_control'),
        roleRule(C2, 1, 'credit', 'revenue_services'),
        roleRule(C3, 1, 'debit', 'vat_output'),
      ],
      { status: 'draft' },
    );
    as(w, w.finance[0]!, 'finance');

    const refused = await httpErrorOf(() =>
      controller.submit(draft, key(), { expectedVersion: 1, effectiveFrom: '2026-08-01' }),
    );
    expect(refused.getStatus()).toBe(422);
    expect(bodyOf(refused)).toEqual({
      code: 'rule_set_unbalanced',
      message: 'The rules do not balance for 1 event type(s)',
      details: { eventTypes: TEST_EVENT },
    });
    expect((await setRow(w, draft)).status).toBe('draft');
    expect(await requestCount(w)).toBe(0);
  });

  it('submit with nobody to approve answers NO_ELIGIBLE_APPROVER', async () => {
    const w = await newWorld({ finance: 1 });
    await publishWorkflow(w);
    const draft = await seedRuleSet(w, STANDARD_RULES, { status: 'draft' });
    as(w, w.finance[0]!, 'finance');

    const refused = await httpErrorOf(() =>
      controller.submit(draft, key(), { expectedVersion: 1, effectiveFrom: '2026-08-01' }),
    );
    expect(refused.getStatus()).toBe(422);
    expect(bodyOf(refused)).toEqual({
      code: 'NO_ELIGIBLE_APPROVER',
      message: 'This rule set cannot be sent for approval: nobody can approve it',
    });
    expect(await setRow(w, draft)).toMatchObject({ status: 'draft', approvalRequestId: null });
    expect(await requestCount(w)).toBe(0);
  });
});

describe('posting preview route', () => {
  it('previews a sample event and a stored event against a draft set, and 404s an unknown event', async () => {
    const w = await newWorld();
    // An active set with no rule for the VAT component, seeded first: an entity holds one draft at a time.
    const partial = await seedRuleSet(w, STANDARD_RULES.slice(0, 2));
    const draft = await seedRuleSet(w, STANDARD_RULES, { status: 'draft' });
    as(w, w.finance[0]!, 'finance');

    const sample = await controller.preview({ event: testEvent(w), ruleSetId: draft });
    expect(sample).toEqual({
      ok: true,
      totalNpr: '113.00',
      lines: [
        {
          lineNo: 1,
          accountId: expect.any(String) as string,
          accountCode: '1100',
          accountName: 'Account 1100',
          side: 'debit',
          amountNpr: '113.00',
          componentKey: C1,
        },
        {
          lineNo: 2,
          accountId: expect.any(String) as string,
          accountCode: '4000',
          accountName: 'Account 4000',
          side: 'credit',
          amountNpr: '100.00',
          componentKey: C2,
        },
        {
          lineNo: 3,
          accountId: expect.any(String) as string,
          accountCode: '2200',
          accountName: 'Account 2200',
          side: 'credit',
          amountNpr: '13.00',
          componentKey: C3,
        },
      ],
    });

    const stored = await recordV2(w, testEvent(w));
    const fromStored = await controller.preview({ postingEventId: stored, ruleSetId: draft });
    expect(fromStored).toMatchObject({ ok: true, totalNpr: '113.00' });

    // Against the partial set the failure carries the plain-word reason.
    const failed = await controller.preview({ postingEventId: stored, ruleSetId: partial });
    expect(failed).toEqual({
      ok: false,
      code: 'NO_RULE',
      detail: { eventType: TEST_EVENT, componentKey: C3 },
      reason: `No posting rule covers ${C3} on ${TEST_EVENT}`,
    });

    const missing = await httpErrorOf(() => controller.preview({ postingEventId: randomUUID() }));
    expect(missing.getStatus()).toBe(404);
    expect(bodyOf(missing)).toMatchObject({
      code: 'posting_original_missing',
      message: 'Posting event not found',
    });

    const both = await httpErrorOf(() =>
      controller.preview({ event: testEvent(w), postingEventId: stored }),
    );
    expect(both.getStatus()).toBe(400);
  });
});

describe('a foreign rule set is not found before its body is read', () => {
  it('save and submit answer 404 to another tenant even with a malformed body', async () => {
    const a = await newWorld();
    const draft = await seedRuleSet(a, STANDARD_RULES, { status: 'draft' });
    const b = await newWorld();
    as(b, b.finance[0]!, 'finance');
    for (const run of [
      () => controller.saveRules(draft, key(), {}),
      () => controller.submit(draft, key(), {}),
    ]) {
      const error = await httpErrorOf(run);
      expect(error.getStatus()).toBe(404);
    }
  });
});

describe('preview dates a stored event by its stored accounting date', () => {
  it('a stored event the period guard moved previews on the moved date, not its payload date', async () => {
    const w = await newWorld();
    const active = await seedRuleSet(w, STANDARD_RULES);
    // From 1 September the VAT role points at a new account, so the date the preview uses shows in the lines.
    const later = await insertAccount(w, '2201', 'liability', 'credit');
    await seedTx(w, (tx) =>
      tx.execute(sql`
        INSERT INTO app.gl_account_roles (tenant_id, organization_id, role_key, gl_account_id, effective_from)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, 'vat_output', ${later}, '2026-09-01')`),
    );
    const recorded = await recordV2(w, testEvent(w));
    // The row as the period guard writes it when it moves a date: the column moves, the payload keeps its date.
    const moved = await seedTx(w, async (tx) => {
      const [row] = await tx.select().from(postingEvents).where(eq(postingEvents.id, recorded));
      const { id: _id, ...rest } = row!;
      const [copy] = await tx
        .insert(postingEvents)
        .values({ ...rest, sourceId: randomUUID(), accountingDate: '2026-09-05' })
        .returning({ id: postingEvents.id });
      return copy!.id;
    });
    as(w, w.finance[0]!, 'finance');
    const preview = await controller.preview({ postingEventId: moved, ruleSetId: active });
    expect(preview).toMatchObject({ ok: true });
    expect(preview.ok && preview.lines.map((l) => l.accountCode)).toEqual(['1100', '4000', '2201']);
  });
});
