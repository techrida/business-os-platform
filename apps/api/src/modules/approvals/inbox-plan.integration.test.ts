// Integration test (real Postgres, needs Docker): the inbox plan at the production planner settings (round 7 wave 2,
// unit IN-2). With `random_page_cost = 1.1` the planner estimated 1 row for the rule-matched requests where there were
// 2,500, and chose nested loops: each request re-read the founder's earlier decisions and walked an approval_steps
// index, 4-5 s per call. The fixture puts thousands of requests at the founder's step and thousands of earlier
// founder decisions in one company, applies the planner settings of infra/postgres/postgresql.conf, and checks that
// no part of the plan that reads approval_steps runs more than once.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { PERMISSIONS, type Permission, type RoleKey, type Scope } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { SKIP_LIVE_PUBLISHER_CHECK } from '../../../test/support/second-person';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { SqlUsersStore } from '../../platform/users/users.store';
import { ApprovalsAdminService } from './admin.service';
import type { Caller } from './ports';
import { ApprovalsService } from './requests.service';

/** Pending requests at each of the three steps, as in the perf data. */
const WAITING = 2500;
/** Approved requests of another document type, and how many of them had their first step decided by the founder. */
const FILLER = 4000;
const DECIDED_ELSEWHERE = 2000;
/** Requests waiting at the founder's step whose first step the founder decided. */
const EARLIER_BY_FOUNDER = 500;

/** The planner settings of the production config, applied with SET LOCAL to each EXPLAIN. */
const PLANNER_SETTINGS = [
  'random_page_cost',
  'effective_cache_size',
  'effective_io_concurrency',
  'work_mem',
  'jit',
] as const;
const conf = readFileSync(
  new URL('../../../../../infra/postgres/postgresql.conf', import.meta.url),
  'utf8',
);
const productionPlanner = PLANNER_SETTINGS.map((name) => {
  const value = new RegExp(`^${name}\\s*=\\s*(\\S+)`, 'm').exec(conf)?.[1];
  if (!value) throw new Error(`${name} is not set in infra/postgres/postgresql.conf`);
  return [name, value] as const;
});

const scope = { tenantId: '', organizationId: '' };
let staffIdpOrgId = '';
const U = { requester: '', acc: '', fin: '', mgmt: '', founder: '' };
let me = '';
let tokenRoles: RoleKey[] = [];
let grants = new Map<Permission, Scope>(PERMISSIONS.map((p) => [p, 'all']));
const statements: { query: string; params: unknown[] }[] = [];

const audit = { record: vi.fn(() => Promise.resolve(undefined)) };
const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};
const caller = {
  current: (): Caller => ({
    scope,
    actor: { kind: 'user' as const, id: me, correlationId: 'test-corr' },
    principal: {
      userId: me,
      zitadelUserId: `z-${me}`,
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: staffIdpOrgId,
      roles: tokenRoles,
      departmentId: null,
      status: 'active',
      grants,
    } satisfies Principal,
  }),
};
const clock = () => new Date('2026-11-08T04:00:00Z');

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let writer: ApprovalsService;
let counted: ApprovalsService;

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Actual Loops': number;
  Plans?: PlanNode[];
}

const readsSteps = (node: PlanNode): boolean =>
  node['Relation Name'] === 'approval_steps' || (node.Plans ?? []).some(readsSteps);

/** Plan nodes that run more than once and read approval_steps: per-request work on that table. */
function repeatedStepReads(node: PlanNode): string[] {
  const here =
    node['Actual Loops'] > 1 && readsSteps(node)
      ? [
          `${node['Node Type']}${node['Relation Name'] ? ` on ${node['Relation Name']}` : ''} x${node['Actual Loops']}`,
        ]
      : [];
  return [...here, ...(node.Plans ?? []).flatMap(repeatedStepReads)];
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 4 });
  const db: Db = drizzle({ client: appPool });
  const countingDb: Db = drizzle({
    client: appPool,
    logger: { logQuery: (query, params) => statements.push({ query, params }) },
  });

  const t = await createTenantWithEntity(ownerPool);
  Object.assign(scope, { tenantId: t.tenantId, organizationId: t.organizationId });
  staffIdpOrgId = t.idpOrgId;
  const staff = async (roleKeys: RoleKey[]) =>
    (
      await createStaffUser(ownerPool, {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        idpOrgId: staffIdpOrgId,
        roleKeys,
      })
    ).userId;
  U.requester = await staff([]);
  U.acc = await staff(['accountant']);
  U.fin = await staff(['finance']);
  U.mgmt = await staff(['management']);
  U.founder = await staff(['founder']);

  const users = new SqlUsersStore(db) as unknown as ConstructorParameters<
    typeof ApprovalsService
  >[3];
  writer = new ApprovalsService(db, audit, notify, users, caller, clock);
  counted = new ApprovalsService(countingDb, audit, notify, users, caller, clock);
  writer.registerSubject({
    documentType: 'test_memo',
    onDecided: () => Promise.resolve(undefined),
    link: (_tx, documentId) => `/memos/${documentId}`,
  });
  const admin = new ApprovalsAdminService(db, audit, caller, clock);
  const spec = {
    documentType: 'test_memo',
    steps: [
      { id: 'a', kind: 'user', user: U.acc, reason: 'accountant checks the memo' },
      { id: 'f', kind: 'user', user: U.fin, reason: 'finance checks the memo' },
      { id: 'fo', kind: 'user', user: U.founder, reason: 'founder signs the memo' },
    ],
    rules: [],
  };
  me = U.founder;
  await admin.createWorkflow({ key: 'test_memo', name: 'Test memo', spec });
  me = U.mgmt;
  await admin.publish('test_memo', 1, SKIP_LIVE_PUBLISHER_CHECK);

  // One request at the founder's step: the accountant and finance approved steps 1 and 2.
  const { requestId } = await withTx(db, scope, systemActor('test'), (tx) =>
    writer.submit(tx, {
      documentType: 'test_memo',
      documentId: randomUUID(),
      documentNumber: 'MEMO-2082/83-00001',
      title: 'Office chairs',
      snapshot: { title: 'Office chairs', amount: '50000.00', currency: 'NPR' },
      facts: { amountNpr: '50000.00' },
      requesterUserId: U.requester,
      sodUserIds: [U.requester],
    }),
  );
  me = U.acc;
  tokenRoles = ['accountant'];
  await writer.act(requestId, { action: 'approve', expectedVersion: 1 }, randomUUID());
  me = U.fin;
  tokenRoles = ['finance'];
  await writer.act(requestId, { action: 'approve', expectedVersion: 2 }, randomUUID());

  // Copies of it. WAITING pending requests at each step (`at`), except the original's place at step 3; among those at
  // the founder's step, the founder decided step 1 of EARLIER_BY_FOUNDER, so the distinct-approver rule keeps them
  // out. And FILLER approved requests (`at` 0) of another document type; the founder decided step 1 of
  // DECIDED_ELSEWHERE of them.
  // About 46,000 audited rows in one statement: longer than the 15 s default statement limit.
  await withTx(
    db,
    scope,
    systemActor('test'),
    (tx) =>
      tx.execute(sql`with copies as (
       select gen_random_uuid() id, n, case when n > ${3 * WAITING - 1}::int then 0 when n % 3 = 0 then 3 else n % 3 end at,
         n <= ${3 * WAITING - 1}::int and n % 3 = 0 and n <= ${3 * EARLIER_BY_FOUNDER}::int
           or n between ${3 * WAITING}::int and ${3 * WAITING - 1 + DECIDED_ELSEWHERE}::int as founder_first
       from generate_series(1, ${3 * WAITING - 1 + FILLER}::int) n
     ),
     added as (
       insert into app.approval_requests
       select (jsonb_populate_record(r, jsonb_build_object(
         'id', c.id, 'document_id', gen_random_uuid(),
         'document_type', case when c.at = 0 then 'test_filler' else r.document_type end,
         'current_seq', case when c.at = 0 then 3 else c.at end,
         'status', case when c.at = 0 then 'approved' else 'pending' end,
         'decided_at', case when c.at = 0 then r.submitted_at end
       ))).*
       from app.approval_requests r cross join copies c
       where r.id = ${requestId}
       returning id
     )
     insert into app.approval_steps
     select (jsonb_populate_record(s, jsonb_build_object(
       'id', gen_random_uuid(), 'request_id', c.id,
       'status', case when c.at = 0 or s.seq < c.at then 'approved' when s.seq = c.at then 'active' else 'waiting' end,
       'activated_at', case when c.at = 0 or s.seq <= c.at then coalesce(s.activated_at, s.decided_at) end,
       'decided_by', case when s.seq = 1 and c.founder_first then ${U.founder}::uuid
         when c.at = 0 or s.seq < c.at then coalesce(s.decided_by, ${U.fin}::uuid) end,
       'decided_at', case when c.at = 0 or s.seq < c.at then coalesce(s.decided_at, s.activated_at) end
     ))).*
     from app.approval_steps s cross join copies c
     where s.request_id = ${requestId} and exists (select 1 from added where added.id = c.id)`),
    { statementTimeoutMs: 120_000 },
  );
  await ownerPool.query('analyze app.approval_requests, app.approval_steps');

  me = U.founder;
  tokenRoles = ['founder'];
  grants = new Map<Permission, Scope>([['approvals.requests.act', 'all']]);
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('inbox plan at the production planner settings', () => {
  const reads: Record<string, () => Promise<unknown>> = {
    list: () => counted.inboxPage({ limit: 25 }),
    count: () => counted.inboxCount(),
    summary: () => counted.inboxSummary(),
  };

  it('counts the requests the founder may decide', async () => {
    const page = await counted.inboxPage({ limit: 25 });
    expect(page.items).toHaveLength(25);
    expect(page.total).toBe(WAITING - EARLIER_BY_FOUNDER);
    expect(await counted.inboxCount()).toEqual({ count: WAITING - EARLIER_BY_FOUNDER });
    const buckets = (await counted.inboxSummary()) as { count: number }[];
    expect(buckets.reduce((sum, b) => sum + b.count, 0)).toBe(WAITING - EARLIER_BY_FOUNDER);
  });

  it.each(Object.keys(reads))(
    '%s reads approval_steps once, not once per request',
    async (name) => {
      statements.length = 0;
      await reads[name]!();
      const sent = statements.find((s) => s.query.includes('jsonb_to_recordset'));
      expect(sent, name).toBeDefined();
      const client = await appPool.connect();
      try {
        await client.query('BEGIN');
        for (const [setting, value] of productionPlanner) {
          await client.query(`SELECT set_config($1, $2, true)`, [setting, value]);
        }
        // A parallel scan shared by leader and workers reports workers+1 loops for one pass, which would read as a rescan.
        await client.query(`SELECT set_config('max_parallel_workers_per_gather', '0', true)`);
        const { rows } = await client.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
          `EXPLAIN (ANALYZE, FORMAT JSON) ${sent!.query}`,
          sent!.params,
        );
        expect(repeatedStepReads(rows[0]!['QUERY PLAN'][0].Plan), name).toEqual([]);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    },
    30_000,
  );
});
