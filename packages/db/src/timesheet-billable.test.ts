// Tests for migration 0227_p5_timesheet_workflow (P5 unit U5). Needs Docker: databases of their own on the run's
// shared postgres:16-alpine (testing/vitest-global-setup.ts). Run with:
//   pnpm --filter @bos/db exec vitest run src/timesheet-billable.test.ts
//
// What 0227 must hold, written as bos_app (the API's role):
//   * the final approval freezes the billable hourly rate of the rate card row it freezes the cost from (NULL when
//     that row has none), and the billable amount is round(hours * rate, 2) for a billable entry and 0 otherwise;
//   * the billable figures are set together, only on an approved entry, and never change after;
//   * a rate card row's billable rates are optional and never negative;
//   * approval_steps stores a 'fact_user' step resolved to a user or to a fallback role, exactly one of them;
//   * on a database migrated through 0225 with live entities: v1 of the timesheet_entry workflow is published for
//     every entity that has workflows and not yet this one.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0227_p5_timesheet_workflow';

let testDb: TestDatabase;
let app: Pool;

type Scope = TenantWithEntity;

const CHECK = (constraint: string) => ({ code: '23514', constraint });

/** Runs fn in one transaction as bos_app, with the audit actor and `scope`'s entity set (like withTx). */
async function inTx<T>(scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'system:timesheet-billable-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.tenant_id', $2, true),
              set_config('bos.organization_id', $3, true)`,
      [randomUUID(), scope.tenantId, scope.organizationId],
    );
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

/** One statement in its own transaction; returns the first row's id when it has RETURNING id. */
async function exec(scope: Scope, sql: string, params: unknown[] = []): Promise<string> {
  return inTx(scope, async (c) => {
    const { rows } = await c.query<{ id?: string }>(sql, params);
    return rows[0]?.id ?? '';
  });
}

async function staffUser(scope: Scope): Promise<string> {
  return (await createStaffUser(app, scope)).userId;
}

/** A manual project of a new customer, managed by a new staff user. */
async function newProject(scope: Scope): Promise<{ projectId: string; pmUserId: string }> {
  const { partyId } = await createParty(app, { tenantId: scope.tenantId, kind: 'customer' });
  await exec(
    scope,
    `UPDATE app.parties
        SET legal_name = 'Acme Pvt. Ltd.', address_line = 'Durbar Marg 1', address_city = 'Kathmandu'
      WHERE tenant_id = $1 AND id = $2`,
    [scope.tenantId, partyId],
  );
  await exec(scope, `INSERT INTO app.customers (id, tenant_id) VALUES ($1, $2)`, [
    partyId,
    scope.tenantId,
  ]);
  const pmUserId = await staffUser(scope);
  const projectId = await exec(
    scope,
    `INSERT INTO app.projects
       (tenant_id, organization_id, code, name, origin, type, customer_party_id, project_manager_user_id,
        manual_reason)
     VALUES ($1, $2, $3, 'Website rebuild', 'manual', 'software', $4, $5, 'No handover yet') RETURNING id`,
    [scope.tenantId, scope.organizationId, `PRJ-${randomUUID().slice(0, 8)}`, partyId, pmUserId],
  );
  return { projectId, pmUserId };
}

interface Fixture {
  scope: Scope;
  userId: string;
  pmUserId: string;
  lineManager: string;
  projectId: string;
  rateId: string;
}

/** An employee with one rate card row from 2026-01-01 (cost 500 an hour, billable `billable` an hour). */
async function setup(billable: string | null): Promise<Fixture> {
  const scope = await createTenantWithEntity(app);
  const { projectId, pmUserId } = await newProject(scope);
  const userId = await staffUser(scope);
  const lineManager = await staffUser(scope);
  const rateId = await exec(
    scope,
    `INSERT INTO app.employee_cost_rates
       (tenant_id, organization_id, user_id, effective_from, hourly_rate, billable_hourly_rate)
     VALUES ($1, $2, $3, '2026-01-01', 500, $4) RETURNING id`,
    [scope.tenantId, scope.organizationId, userId, billable],
  );
  return { scope, userId, pmUserId, lineManager, projectId, rateId };
}

/** A half-day entry (4.00 hours on 2026-11-30), submitted and approved by the line manager. */
async function atFinalStage(f: Fixture, billable: boolean): Promise<string> {
  const entryId = await exec(
    f.scope,
    `INSERT INTO app.timesheet_entries
       (tenant_id, organization_id, user_id, project_id, work_date, unit, quantity, workday_hours, hours, billable,
        description)
     VALUES ($1, $2, $3, $4, '2026-11-30', 'half_day', 1, 8.00, 4.00, $5, 'Build') RETURNING id`,
    [f.scope.tenantId, f.scope.organizationId, f.userId, f.projectId, billable],
  );
  await exec(
    f.scope,
    `UPDATE app.timesheet_entries SET status = 'submitted', submitted_at = now() WHERE id = $1`,
    [entryId],
  );
  await exec(
    f.scope,
    `UPDATE app.timesheet_entries SET status = 'line_manager_approved', line_manager_approved_at = now(),
       line_manager_approved_by = $2 WHERE id = $1`,
    [entryId, f.lineManager],
  );
  return entryId;
}

/** The final approval, freezing the cost (500 an hour, 2000.00) and the given billable rate and amount. */
function approve(
  f: Fixture,
  entryId: string,
  billableRate: string | null,
  billableAmount: string | null,
): Promise<string> {
  return exec(
    f.scope,
    `UPDATE app.timesheet_entries SET status = 'approved', approved_at = now(), approved_by = $2,
       cost_rate_id = $3, frozen_cost_rate = 500, cost_currency = 'NPR', computed_cost = 2000.00,
       frozen_billable_rate = $4, computed_billable_amount = $5
     WHERE id = $1`,
    [entryId, f.pmUserId, f.rateId, billableRate, billableAmount],
  );
}

async function billableFigures(entryId: string) {
  const { rows } = await app.query<{
    frozen_billable_rate: string | null;
    computed_billable_amount: string | null;
  }>(
    'SELECT frozen_billable_rate, computed_billable_amount FROM app.timesheet_entries WHERE id = $1',
    [entryId],
  );
  return rows[0];
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await testDb?.drop();
});

describe('billable figures frozen on the final approval (D-P5-07)', () => {
  const costRateCheck = CHECK('timesheet_entries_cost_rate_check');

  it('freezes the billable rate of the rate card row in force and its amount', async () => {
    const f = await setup('1250.5');
    const entryId = await atFinalStage(f, true);
    await approve(f, entryId, '1250.5', '5002.00');
    expect(await billableFigures(entryId)).toEqual({
      frozen_billable_rate: '1250.500000',
      computed_billable_amount: '5002.00',
    });
  });

  it('refuses a billable rate other than the row in force, or none when the row has one', async () => {
    const f = await setup('1250');
    // A later row is in force on the work date, at another billable rate.
    await exec(
      f.scope,
      `INSERT INTO app.employee_cost_rates
         (tenant_id, organization_id, user_id, effective_from, hourly_rate, billable_hourly_rate)
       VALUES ($1, $2, $3, '2026-12-01', 500, 1400)`,
      [f.scope.tenantId, f.scope.organizationId, f.userId],
    );
    const entryId = await atFinalStage(f, true);
    await expect(approve(f, entryId, '1400', '5600.00')).rejects.toMatchObject(costRateCheck);
    await expect(approve(f, entryId, '1200', '4800.00')).rejects.toMatchObject(costRateCheck);
    await expect(approve(f, entryId, null, null)).rejects.toMatchObject(costRateCheck);
    // The right rate at the wrong amount, or without its amount.
    await expect(approve(f, entryId, '1250', '4800.00')).rejects.toMatchObject(
      CHECK('timesheet_entries_billable_frozen_check'),
    );
    await expect(approve(f, entryId, '1250', null)).rejects.toMatchObject(
      CHECK('timesheet_entries_billable_fields_check'),
    );
    await approve(f, entryId, '1250', '5000.00');
  });

  it('freezes NULL and NULL when the rate card row has no billable rate', async () => {
    const f = await setup(null);
    const entryId = await atFinalStage(f, true);
    await expect(approve(f, entryId, '1250', '5000.00')).rejects.toMatchObject(costRateCheck);
    await expect(approve(f, entryId, '0', '0.00')).rejects.toMatchObject(costRateCheck);
    await approve(f, entryId, null, null);
    expect(await billableFigures(entryId)).toEqual({
      frozen_billable_rate: null,
      computed_billable_amount: null,
    });
  });

  it('freezes the rate but an amount of 0 for a non-billable entry', async () => {
    const f = await setup('1250');
    const entryId = await atFinalStage(f, false);
    await expect(approve(f, entryId, '1250', '5000.00')).rejects.toMatchObject(
      CHECK('timesheet_entries_billable_frozen_check'),
    );
    await approve(f, entryId, '1250', '0');
    expect(await billableFigures(entryId)).toEqual({
      frozen_billable_rate: '1250.000000',
      computed_billable_amount: '0.00',
    });
  });

  it('never changes the billable figures of an approved entry', async () => {
    const f = await setup('1250');
    const entryId = await atFinalStage(f, true);
    await approve(f, entryId, '1250', '5000.00');
    const immutable = CHECK('timesheet_entries_immutable_check');
    await expect(
      exec(
        f.scope,
        'UPDATE app.timesheet_entries SET frozen_billable_rate = 1300, computed_billable_amount = 5200.00 WHERE id = $1',
        [entryId],
      ),
    ).rejects.toMatchObject(immutable);
    await expect(
      exec(
        f.scope,
        'UPDATE app.timesheet_entries SET frozen_billable_rate = NULL, computed_billable_amount = NULL WHERE id = $1',
        [entryId],
      ),
    ).rejects.toMatchObject(immutable);
    expect(await billableFigures(entryId)).toEqual({
      frozen_billable_rate: '1250.000000',
      computed_billable_amount: '5000.00',
    });
  });

  it('keeps the billable figures off an entry that is not approved', async () => {
    const f = await setup('1250');
    const draftId = await exec(
      f.scope,
      `INSERT INTO app.timesheet_entries
         (tenant_id, organization_id, user_id, project_id, work_date, unit, quantity, hours, billable, description)
       VALUES ($1, $2, $3, $4, '2026-11-30', 'hours', 4, 4, true, 'Build') RETURNING id`,
      [f.scope.tenantId, f.scope.organizationId, f.userId, f.projectId],
    );
    await expect(
      exec(
        f.scope,
        'UPDATE app.timesheet_entries SET frozen_billable_rate = 1250, computed_billable_amount = 5000.00 WHERE id = $1',
        [draftId],
      ),
    ).rejects.toMatchObject(CHECK('timesheet_entries_billable_frozen_check'));
    // In flight, the figures are decision columns: no move, no change.
    const entryId = await atFinalStage(f, true);
    await expect(
      exec(
        f.scope,
        'UPDATE app.timesheet_entries SET frozen_billable_rate = 1250, computed_billable_amount = 5000.00 WHERE id = $1',
        [entryId],
      ),
    ).rejects.toMatchObject(CHECK('timesheet_entries_locked_check'));
    // A return keeps them off too.
    await expect(
      exec(
        f.scope,
        `UPDATE app.timesheet_entries SET status = 'returned', decision_reason = 'Split it',
           line_manager_approved_at = NULL, line_manager_approved_by = NULL,
           frozen_billable_rate = 1250, computed_billable_amount = 5000.00 WHERE id = $1`,
        [entryId],
      ),
    ).rejects.toMatchObject(CHECK('timesheet_entries_billable_frozen_check'));
  });

  it('keeps a billable rate optional and never negative', async () => {
    const f = await setup(null);
    const rate = (from: string, hourly: string | null, daily: string | null) =>
      exec(
        f.scope,
        `INSERT INTO app.employee_cost_rates
           (tenant_id, organization_id, user_id, effective_from, hourly_rate, billable_hourly_rate, billable_daily_rate)
         VALUES ($1, $2, $3, $4, 500, $5, $6)`,
        [f.scope.tenantId, f.scope.organizationId, f.userId, from, hourly, daily],
      );
    const refused = CHECK('employee_cost_rates_billable_rates_check');
    await expect(rate('2026-03-01', '-1', null)).rejects.toMatchObject(refused);
    await expect(rate('2026-03-01', null, '-0.01')).rejects.toMatchObject(refused);
    await rate('2026-03-01', '0', '0');
    await rate('2026-04-01', '1250', '10000');
  });
});

describe('approval_steps kind fact_user (D-P5-11)', () => {
  /** A pending timesheet_entry request of `scope`, on a definition and version of its own. */
  async function pendingRequest(scope: Scope, requester: string): Promise<string> {
    return inTx(scope, async (c) => {
      const definition = await c.query<{ id: string }>(
        `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
         VALUES ($1, $2, 'timesheet_entry', 'Timesheet entry', 'timesheet_entry') RETURNING id`,
        [scope.tenantId, scope.organizationId],
      );
      const version = await c.query<{ id: string }>(
        `INSERT INTO app.workflow_versions
           (tenant_id, organization_id, definition_id, version, status, spec, published_at)
         VALUES ($1, $2, $3, 1, 'published', '{"documentType":"timesheet_entry","steps":[],"rules":[]}'::jsonb, now())
         RETURNING id`,
        [scope.tenantId, scope.organizationId, definition.rows[0]!.id],
      );
      const request = await c.query<{ id: string }>(
        `INSERT INTO app.approval_requests
           (tenant_id, organization_id, definition_id, workflow_version_id, document_type, document_id,
            document_number, title, snapshot, snapshot_sha256, facts, requester_user_id, sod_user_ids, status,
            current_seq)
         VALUES ($1, $2, $3, $4, 'timesheet_entry', $5, 'TS-1', 'Time', '{}'::jsonb, decode(repeat('00', 32), 'hex'),
                 '{}'::jsonb, $6, ARRAY[$6]::uuid[], 'pending', 1)
         RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          definition.rows[0]!.id,
          version.rows[0]!.id,
          randomUUID(),
          requester,
        ],
      );
      return request.rows[0]!.id;
    });
  }

  it('stores a fact_user step resolved to a user or to a fallback role, exactly one of them', async () => {
    const scope = await createTenantWithEntity(app);
    const requester = await staffUser(scope);
    const pm = await staffUser(scope);
    const requestId = await pendingRequest(scope, requester);
    const step = (seq: number, roleKey: string | null, userId: string | null) =>
      exec(
        scope,
        `INSERT INTO app.approval_steps (tenant_id, organization_id, request_id, seq, kind, role_key, user_id, reason)
         VALUES ($1, $2, $3, $4, 'fact_user', $5, $6, 'Project Manager approval') RETURNING id`,
        [scope.tenantId, scope.organizationId, requestId, seq, roleKey, userId],
      );
    await expect(step(1, null, pm)).resolves.toMatch(/[0-9a-f-]{36}/);
    await expect(step(2, 'operations_head', null)).resolves.toMatch(/[0-9a-f-]{36}/);
    const target = CHECK('approval_steps_target_check');
    await expect(step(3, 'operations_head', pm)).rejects.toMatchObject(target);
    await expect(step(3, null, null)).rejects.toMatchObject(target);
    await expect(
      exec(
        scope,
        `INSERT INTO app.approval_steps (tenant_id, organization_id, request_id, seq, kind, user_id, reason)
         VALUES ($1, $2, $3, 3, 'project_manager', $4, 'x')`,
        [scope.tenantId, scope.organizationId, requestId, pm],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

describe('0227 workflow seed on live entities', () => {
  let seedDb: TestDatabase;
  let owner: Pool;
  const folders: string[] = [];
  let running: TenantWithEntity;
  let customised: TenantWithEntity;
  let bare: TenantWithEntity;
  const OWN_SPEC = { documentType: 'timesheet_entry', steps: [], rules: [], marker: 'own' };

  async function migrateThrough(tag: string): Promise<void> {
    const journal = JSON.parse(
      await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
    ) as { entries: JournalEntry[] };
    const index = journal.entries.findIndex((entry) => entry.tag === tag);
    expect(index, `${tag} is in the journal`).toBeGreaterThan(0);
    const folder = await mkdtemp(join(tmpdir(), `bos-through-${tag.slice(0, 4)}-`));
    folders.push(folder);
    await mkdir(join(folder, 'meta'));
    const through = journal.entries.slice(0, index + 1);
    await writeFile(
      join(folder, 'meta/_journal.json'),
      JSON.stringify({ ...journal, entries: through }),
    );
    for (const entry of through) {
      await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    }
    await runMigrations(seedDb.ownerUrl, folder);
  }

  async function addWorkflow(org: TenantWithEntity, key: string, spec: object): Promise<void> {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `SELECT set_config('bos.actor_kind', 'system', true),
                set_config('bos.actor_id', 'timesheet-migration-test', true),
                set_config('bos.correlation_id', $1, true),
                set_config('bos.tenant_id', $2, true),
                set_config('bos.organization_id', $3, true)`,
        [randomUUID(), org.tenantId, org.organizationId],
      );
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
         VALUES ($1, $2, $3, $3, $3) RETURNING id`,
        [org.tenantId, org.organizationId, key],
      );
      const { rows: versions } = await c.query<{ id: string }>(
        `INSERT INTO app.workflow_versions
           (tenant_id, organization_id, definition_id, version, status, spec, published_at)
         VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now()) RETURNING id`,
        [org.tenantId, org.organizationId, rows[0]!.id, JSON.stringify(spec)],
      );
      await c.query('UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2', [
        versions[0]!.id,
        rows[0]!.id,
      ]);
      await c.query('COMMIT');
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }
  }

  async function workflow(org: TenantWithEntity, key: string) {
    const { rows } = await owner.query<{
      name: string;
      document_type: string;
      status: string;
      version: number;
      spec: Record<string, unknown>;
      current: boolean;
    }>(
      `SELECT d.name, d.document_type, v.status, v.version, v.spec, d.current_version_id = v.id AS current
         FROM app.workflow_definitions d JOIN app.workflow_versions v ON v.definition_id = d.id
        WHERE d.tenant_id = $1 AND d.organization_id = $2 AND d.key = $3`,
      [org.tenantId, org.organizationId, key],
    );
    return rows;
  }

  beforeAll(async () => {
    seedDb = await createTestDatabase({ migrated: false });
    owner = new Pool({ connectionString: seedDb.ownerUrl, max: 2 });
    await migrateThrough('0225_p5_pm_execution');
    running = await createTenantWithEntity(owner);
    customised = await createTenantWithEntity(owner);
    bare = await createTenantWithEntity(owner);
    const quotation = { documentType: 'quotation_version', steps: [], rules: [] };
    await addWorkflow(running, 'quotation_version', quotation);
    await addWorkflow(customised, 'quotation_version', quotation);
    await addWorkflow(customised, 'timesheet_entry', OWN_SPEC);
    await migrateThrough(TAG);
  }, 240_000);

  afterAll(async () => {
    await owner?.end();
    await seedDb?.drop();
    for (const folder of folders) await rm(folder, { recursive: true, force: true });
  });

  it('publishes v1 of timesheet_entry for an entity with workflows, line manager then Project Manager', async () => {
    const rows = await workflow(running, 'timesheet_entry');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Timesheet entry',
      document_type: 'timesheet_entry',
      status: 'published',
      version: 1,
      current: true,
    });
    expect(rows[0]!.spec).toEqual({
      documentType: 'timesheet_entry',
      steps: [
        {
          id: 'line_manager',
          kind: 'department_head',
          fallbackRoles: ['operations_head', 'management'],
          reason: "Line manager approval: the head of the employee's department",
        },
        {
          id: 'project_manager',
          kind: 'fact_user',
          fact: 'projectManagerUserId',
          fallbackRoles: ['operations_head', 'management'],
          reason: 'Project Manager approval of time logged on the project',
        },
      ],
      rules: [],
      distinctApprovers: true,
      sla: {
        remindAfterHours: 24,
        escalateAfterHours: 72,
        escalateTo: { role: 'operations_head' },
      },
    });
    const { rows: audit } = await owner.query<{ actor_id: string }>(
      `SELECT DISTINCT actor_id FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'workflow_definitions'`,
      [running.tenantId],
    );
    expect(audit.map((r) => r.actor_id)).toContain('system:migration-0227');
  });

  it("leaves an entity's own timesheet workflow alone and seeds none for an entity without workflows", async () => {
    const own = await workflow(customised, 'timesheet_entry');
    expect(own).toHaveLength(1);
    expect(own[0]!.spec).toEqual(OWN_SPEC);
    expect(await workflow(bare, 'timesheet_entry')).toEqual([]);
  });
});
