// Tests for migrations 0224_p5_projects_core and 0225_p5_pm_execution (P5 unit U1), 0226_p5_project_lifecycle (P5
// unit U3: eight statuses, plan_version, cancellation) and their Drizzle mirrors (src/schema/projects.ts,
// src/schema/pm.ts). Needs Docker: databases of their own on the run's shared postgres:16-alpine
// (testing/vitest-global-setup.ts). Run with:
//   pnpm --filter @bos/db exec vitest run src/projects.test.ts
//
// What the migrations must hold:
//   * the journal lists them and 0227 (idx 124 to 127) and the Drizzle files describe the SQL: the same tables,
//     columns, foreign keys, unique keys, checks and indexes, and the same allow-lists as the exported catalogues;
//   * on the fully migrated schema checkTenancy() (strict) and checkAudit() find nothing;
//   * writing as bos_app (the API's role): a project or handover never names another customer's sales order
//     (carry-forward 6) or another entity's; budget totals and NPR equivalents are consistent (carry-forward 8);
//     approved budgets and timesheet entries never change, except approved -> superseded by a later revision
//     (carry-forward 7); a change request's signed-addendum flag follows |NPR equivalent| > 100,000, descopes
//     included (carry-forward 2); a milestone is internal by default (carry-forward 5); the project lifecycle, from
//     Draft, with activation on an approved baseline and its closure gate (D-P5-02, D-P5-10); the handover <-> project
//     link one to one on one order; a budget line write and a concurrent approval serialise, and supersession commits
//     with the replacement's approval; timesheet entries walk both approval stages and freeze the rate in force;
//     waivers rest on an approved uat_waiver decision (D-P5-12); work items never parent or relate to themselves,
//     keep a fractional sort order, and are assigned only to team members;
//   * on a database migrated through 0223 with live tenants: the P5 grants of DEFAULT_ROLE_PERMISSIONS (and all of
//     customer_admin's) land only in tenants that already hold role_permissions rows, and the project_budget,
//     change_request and uat_waiver workflows are published for every entity that has workflows, with the AD8
//     Founder-as-requester split.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import * as pm from './schema/pm.js';
import * as projects from './schema/projects.js';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG_CORE = '0224_p5_projects_core';
const TAG_PM = '0225_p5_pm_execution';
const SQL_CORE = readFileSync(new URL(`../migrations/${TAG_CORE}.sql`, import.meta.url), 'utf8');
const SQL_PM = readFileSync(new URL(`../migrations/${TAG_PM}.sql`, import.meta.url), 'utf8');
const TAG_LIFECYCLE = '0226_p5_project_lifecycle';
const SQL_LIFECYCLE = readFileSync(
  new URL(`../migrations/${TAG_LIFECYCLE}.sql`, import.meta.url),
  'utf8',
);
const TAG_TIMESHEET = '0227_p5_timesheet_workflow';
/** 0227's billable columns and checks on two of these tables (its approval_steps changes are not P5 tables). */
const SQL_BILLABLE = readFileSync(
  new URL(`../migrations/${TAG_TIMESHEET}.sql`, import.meta.url),
  'utf8',
)
  .split('\n')
  .filter((line) => /^ALTER TABLE "app"\."(employee_cost_rates|timesheet_entries)" /.test(line))
  .join('\n');
const TAG_C29 = '0895_project_business_category';
const SQL_C29 = readFileSync(new URL(`../migrations/${TAG_C29}.sql`, import.meta.url), 'utf8');
const TAG_CONTRACT_LINK = '0970_project_contract_link';
/** 0970's column and foreign key on projects (C17); the key is SQL only (see SQL_ONLY_FOREIGN_KEYS). */
const SQL_CONTRACT_LINK = readFileSync(
  new URL(`../migrations/${TAG_CONTRACT_LINK}.sql`, import.meta.url),
  'utf8',
)
  .split('\n')
  .filter((line) => /^ALTER TABLE "app"\."projects" /.test(line))
  .join('\n');

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Drizzle parity (no database): the same parser as sales-schema.test.ts.
// ---------------------------------------------------------------------------------------------------------------

type Kind = 'foreignKey' | 'unique' | 'check' | 'index';

interface Shape {
  columns: string[];
  columnTypes: string[];
  names: Record<Kind, string[]>;
}

const empty = (): Shape => ({
  columns: [],
  columnTypes: [],
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

/** Foreign keys the SQL adds that the Drizzle files leave out on purpose (cycles; see their header comments). */
const SQL_ONLY_FOREIGN_KEYS = [
  'projects_handover_fk',
  'timesheet_entries_work_item_fk',
  'projects_contract_fk',
];

/** `"a", "b"` -> `a,b`. */
const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');

function sqlEntry(kind: Kind, name: string, definition: string): string {
  if (kind === 'foreignKey') {
    const m = /^FOREIGN KEY \(([^)]*)\) REFERENCES "app"\."(\w+)"\(([^)]*)\)/.exec(definition);
    if (!m) throw new Error(`unparsed foreign key ${name}: ${definition}`);
    return `${name} (${cols(m[1] ?? '')}) -> ${m[2] ?? ''}(${cols(m[3] ?? '')})`;
  }
  if (kind === 'unique') {
    const m = /^UNIQUE\(([^)]*)\)/.exec(definition);
    if (!m) throw new Error(`unparsed unique key ${name}: ${definition}`);
    return `${name} (${cols(m[1] ?? '')})`;
  }
  return name;
}

function kindOf(definition: string): Kind {
  if (definition.startsWith('FOREIGN KEY')) return 'foreignKey';
  if (definition.startsWith('UNIQUE')) return 'unique';
  if (definition.startsWith('CHECK')) return 'check';
  throw new Error(`unknown constraint: ${definition}`);
}

function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  const shapeOf = (table: string) => {
    const shape = tables.get(table) ?? empty();
    tables.set(table, shape);
    return shape;
  };
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape = shapeOf(block[1] ?? '');
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" (.*?),?$/.exec(line);
      if (constraint) {
        const kind = kindOf(constraint[2] ?? '');
        shape.names[kind].push(sqlEntry(kind, constraint[1] ?? '', constraint[2] ?? ''));
        continue;
      }
      const column =
        /^\s*"(\w+)" (.+?)(?: GENERATED ALWAYS AS \(.*\) STORED)?(?: PRIMARY KEY)?(?: DEFAULT .+?)?( NOT NULL)?,?$/.exec(
          line,
        );
      if (column) {
        shape.columns.push(column[1] ?? '');
        shape.columnTypes.push(
          `${column[1] ?? ''} ${column[2] ?? ''}${column[3] !== undefined || line.includes('PRIMARY KEY') ? ' not null' : ''}`,
        );
      }
    }
  }
  // One-line ALTERs, in file order: 0226 drops and re-adds checks of 0224 and adds columns; 0227 adds columns and
  // checks to two tables (only those lines reach this parser).
  for (const m of text.matchAll(
    /ALTER TABLE "app"\."(\w+)" (?:ADD CONSTRAINT "(\w+)" (.*)|DROP CONSTRAINT "(\w+)"|ADD COLUMN "(\w+)" (.*));/g,
  )) {
    const shape = shapeOf(m[1] ?? '');
    if (m[4] !== undefined) {
      for (const kind of Object.keys(shape.names) as Kind[]) {
        shape.names[kind] = shape.names[kind].filter(
          (entry) => entry !== m[4] && !entry.startsWith(`${m[4]} `),
        );
      }
      continue;
    }
    if (m[5] !== undefined) {
      shape.columns.push(m[5]);
      const column = /^(.+?)(?: DEFAULT .+?)?( NOT NULL)?$/.exec(m[6] ?? '');
      if (!column) throw new Error(`unparsed column ${m[5]} in ${m[6] ?? ''}`);
      shape.columnTypes.push(
        `${m[5]} ${column[1] ?? ''}${column[2] !== undefined ? ' not null' : ''}`,
      );
      continue;
    }
    if (SQL_ONLY_FOREIGN_KEYS.includes(m[2] ?? '')) continue;
    const kind = kindOf(m[3] ?? '');
    shape.names[kind].push(sqlEntry(kind, m[2] ?? '', m[3] ?? ''));
  }
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(([^)]*)\)/g,
  )) {
    shapeOf(m[2] ?? '').names.index.push(`${m[1] ?? ''} (${cols(m[3] ?? '')})`);
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    columnTypes: config.columns.map(
      (c) => `${c.name} ${c.getSQLType()}${c.notNull ? ' not null' : ''}`,
    ),
    names: {
      foreignKey: config.foreignKeys.map((fk) => {
        const ref = fk.reference();
        const parent = getTableConfig(ref.foreignTable).name;
        const own = ref.columns.map((c) => c.name).join(',');
        const theirs = ref.foreignColumns.map((c) => c.name).join(',');
        return `${fk.getName()} (${own}) -> ${parent}(${theirs})`;
      }),
      unique: config.uniqueConstraints.map(
        (u) => `${u.getName() ?? '(unnamed)'} (${u.columns.map((c) => c.name).join(',')})`,
      ),
      check: config.checks.map((c) => c.name),
      index: config.indexes.map(
        (i) =>
          `${i.config.name ?? '(unnamed)'} (${i.config.columns
            .map((c) => ('name' in c ? c.name : '(sql)'))
            .join(',')})`,
      ),
    },
  };
}

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  columnTypes: [...shape.columnTypes]
    .map((type) => type.toLowerCase().replace(/\s+/g, ' ').replace(/,\s*/g, ', '))
    .sort(),
  names: {
    foreignKey: [...shape.names.foreignKey].sort(),
    unique: [...shape.names.unique].sort(),
    check: [...shape.names.check].sort(),
    index: [...shape.names.index].sort(),
  },
});

const DRIZZLE: Record<string, PgTable> = {
  project_settings: projects.projectSettings,
  projects: projects.projects,
  project_handovers: projects.projectHandovers,
  project_team_members: projects.projectTeamMembers,
  project_closure_checklists: projects.projectClosureChecklists,
  project_budgets: projects.projectBudgets,
  project_budget_lines: projects.projectBudgetLines,
  project_milestones: projects.projectMilestones,
  project_deliverables: projects.projectDeliverables,
  employee_cost_rates: projects.employeeCostRates,
  timesheet_entries: projects.timesheetEntries,
  project_change_requests: projects.projectChangeRequests,
  uat_sessions: projects.uatSessions,
  uat_test_cases: projects.uatTestCases,
  uat_waivers: projects.uatWaivers,
  uat_observations: projects.uatObservations,
  uat_waiver_observations: projects.uatWaiverObservations,
  project_portal_comments: projects.projectPortalComments,
  project_shared_documents: projects.projectSharedDocuments,
  pm_states: pm.pmStates,
  pm_labels: pm.pmLabels,
  pm_cycles: pm.pmCycles,
  pm_work_items: pm.pmWorkItems,
  pm_work_item_assignees: pm.pmWorkItemAssignees,
  pm_work_item_labels: pm.pmWorkItemLabels,
  pm_work_item_relations: pm.pmWorkItemRelations,
  pm_cycle_work_items: pm.pmCycleWorkItems,
  pm_work_item_comments: pm.pmWorkItemComments,
  pm_saved_views: pm.pmSavedViews,
};

/** The quoted values of `"<column>" in ('a', 'b')` inside the named CHECK constraint (0226's when it re-adds it). */
function checkList(constraint: string, column: string): string[] {
  const line = new RegExp(`CONSTRAINT "${constraint}" CHECK \\((.*)\\)[,;]?$`, 'm').exec(
    `${SQL_LIFECYCLE}\n${SQL_CORE}\n${SQL_PM}\n${SQL_C29}`,
  );
  if (!line) throw new Error(`no CHECK ${constraint}`);
  const list = new RegExp(`"${column}"(?:->>'\\w+')? in \\(([^)]*)\\)`).exec(line[1] ?? '');
  if (!list) throw new Error(`no "${column}" in (...) in ${constraint}`);
  return [...(list[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
}

describe('0224, 0225, 0226, 0227 and their Drizzle schemas', () => {
  const parsed = parseSql(
    `${SQL_CORE}\n${SQL_PM}\n${SQL_LIFECYCLE}\n${SQL_BILLABLE}\n${SQL_C29}\n${SQL_CONTRACT_LINK}`,
  );

  it('are the journal entries 124 to 127, right after 0223', () => {
    const journal = JSON.parse(
      readFileSync(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
    ) as { entries: JournalEntry[] };
    const from = journal.entries.findIndex(
      (entry) => entry.tag === '0223_audit_entity_user_actors',
    );
    const tail = journal.entries
      .slice(from, from + 5)
      .map(({ idx, when, tag }) => ({ idx, when, tag }));
    expect(tail).toEqual([
      { idx: 123, when: 1783000000169, tag: '0223_audit_entity_user_actors' },
      { idx: 124, when: 1783000000170, tag: TAG_CORE },
      { idx: 125, when: 1783000000171, tag: TAG_PM },
      { idx: 126, when: 1783000000172, tag: TAG_LIFECYCLE },
      { idx: 127, when: 1783000000173, tag: TAG_TIMESHEET },
    ]);
  });

  it('create the same 29 tables (plus the sales_orders key 0224 adds)', () => {
    expect([...parsed.keys()].filter((t) => t !== 'sales_orders').sort()).toEqual(
      Object.keys(DRIZZLE).sort(),
    );
    expect(parsed.get('sales_orders')?.names.unique).toEqual([
      'sales_orders_tenant_org_id_customer_unique (tenant_id,organization_id,id,customer_party_id)',
    ]);
  });

  it('0970 adds contract_id to projects with a SQL-only key', () => {
    expect(SQL_CONTRACT_LINK).toContain(
      'ALTER TABLE "app"."projects" ADD COLUMN "contract_id" uuid;',
    );
    expect(SQL_CONTRACT_LINK).toContain(
      'ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_contract_fk" FOREIGN KEY ("tenant_id", "organization_id", "contract_id") REFERENCES "app"."contracts"("tenant_id", "organization_id", "id");',
    );
    expect(parsed.get('projects')?.columns).toContain('contract_id');
  });

  it.each(Object.keys(DRIZZLE))('%s: same columns, keys, checks and indexes', (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    expect(sorted(drizzleShape(table))).toEqual(sorted(parsed.get(name) ?? empty()));
  });

  it('keeps the SQL allow-lists equal to the exported catalogues', () => {
    const pairs: [string, string, readonly string[]][] = [
      ['projects_status_check', 'status', projects.PROJECT_STATUSES],
      ['projects_origin_check', 'origin', projects.PROJECT_ORIGINS],
      ['projects_type_check', 'type', projects.PROJECT_TYPES],
      [
        'projects_business_category_check',
        'business_category',
        projects.PROJECT_BUSINESS_CATEGORIES,
      ],
      ['projects_currency_check', 'currency', projects.P5_CURRENCIES],
      ['project_handovers_status_check', 'status', projects.PROJECT_HANDOVER_STATUSES],
      ['project_closure_checklists_item_check', 'item', projects.PROJECT_CLOSURE_ITEMS],
      ['project_closure_checklists_state_check', 'state', projects.PROJECT_CLOSURE_ITEM_STATES],
      ['project_budgets_kind_check', 'kind', projects.PROJECT_BUDGET_KINDS],
      ['project_budgets_status_check', 'status', projects.PROJECT_BUDGET_STATUSES],
      ['project_budget_lines_category_check', 'category', projects.PROJECT_BUDGET_LINE_CATEGORIES],
      ['project_milestones_status_check', 'status', projects.PROJECT_MILESTONE_STATUSES],
      [
        'project_milestones_billing_status_check',
        'billing_status',
        projects.PROJECT_MILESTONE_BILLING_STATUSES,
      ],
      ['project_deliverables_status_check', 'status', projects.PROJECT_DELIVERABLE_STATUSES],
      ['timesheet_entries_unit_check', 'unit', projects.TIMESHEET_UNITS],
      ['timesheet_entries_status_check', 'status', projects.TIMESHEET_ENTRY_STATUSES],
      ['project_change_requests_status_check', 'status', projects.CHANGE_REQUEST_STATUSES],
      ['project_change_requests_origin_check', 'origin', projects.CHANGE_REQUEST_ORIGINS],
      ['project_change_requests_pricing_check', 'pricing', projects.CHANGE_REQUEST_PRICING],
      [
        'project_change_requests_customer_decision_check',
        'customer_decision',
        projects.CHANGE_REQUEST_CUSTOMER_DECISIONS,
      ],
      [
        'project_change_requests_descope_mode_check',
        'descope_mode',
        projects.CHANGE_REQUEST_DESCOPE_MODES,
      ],
      ['uat_sessions_status_check', 'status', projects.UAT_SESSION_STATUSES],
      ['uat_test_cases_result_check', 'result', projects.UAT_TEST_CASE_RESULTS],
      ['uat_waivers_status_check', 'status', projects.UAT_WAIVER_STATUSES],
      ['uat_observations_severity_check', 'severity', projects.UAT_SEVERITIES],
      ['uat_observations_status_check', 'status', projects.UAT_OBSERVATION_STATUSES],
      ['project_portal_comments_author_kind_check', 'author_kind', projects.PORTAL_AUTHOR_KINDS],
      ['project_shared_documents_kind_check', 'kind', projects.PROJECT_SHARED_DOCUMENT_KINDS],
      ['project_shared_documents_shared_by_check', 'shared_by', projects.PORTAL_AUTHOR_KINDS],
      ['pm_states_group_check', 'group', pm.PM_STATE_GROUPS],
      ['pm_work_items_priority_check', 'priority', pm.PM_PRIORITIES],
      ['pm_work_item_relations_type_check', 'relation_type', pm.PM_RELATION_TYPES],
      ['pm_saved_views_layout_check', 'display_filters', pm.PM_LAYOUTS],
    ];
    for (const [constraint, column, catalogue] of pairs) {
      expect(checkList(constraint, column), constraint).toEqual([...catalogue]);
    }
  });

  it('names the cost columns the audit trail redacts (cost-redaction.ts)', () => {
    // COST_COLUMNS_BY_TABLE, read from the API's source: every P5 entry names real columns of its table, the P5
    // entries are exactly these, and every rate, cost or margin column of a P5 table is in them (so a new one fails
    // here until the redaction list names it).
    const source = readFileSync(
      new URL('../../../apps/api/src/platform/audit/cost-redaction.ts', import.meta.url),
      'utf8',
    );
    const block =
      /COST_COLUMNS_BY_TABLE[^=]*= new Map\(\[([\s\S]*?)\n\]\);/.exec(source)?.[1] ?? '';
    const redacted = new Map(
      [...block.matchAll(/\[\s*'(\w+)',\s*\{\s*permission:\s*\w+,\s*keys:\s*\[([^\]]*)\]/g)].map(
        (m) => [m[1] ?? '', [...(m[2] ?? '').matchAll(/'(\w+)'/g)].map((k) => k[1] ?? '').sort()],
      ),
    );
    expect(redacted.size, 'parsed COST_COLUMNS_BY_TABLE').toBeGreaterThanOrEqual(5);
    const p5 = new Map([...redacted].filter(([table]) => table in DRIZZLE));
    expect(Object.fromEntries(p5)).toEqual({
      employee_cost_rates: [
        'billable_daily_rate',
        'billable_hourly_rate',
        'daily_rate',
        'hourly_rate',
      ],
      timesheet_entries: [
        'computed_billable_amount',
        'computed_cost',
        'frozen_billable_rate',
        'frozen_cost_rate',
      ],
      project_change_requests: ['internal_cost_impact_npr', 'margin_impact_pct'],
    });
    // The one exception: budget amounts (project_budgets.total_amount and total_npr_equiv, project_budget_lines.amount
    // and npr_equiv) follow project.budget.read, record-scoped, not project.cost.read (lead decision, P5-U1 fix
    // round 2), so the trail's cost filter does not list them.
    expect(p5.has('project_budgets')).toBe(false);
    expect(p5.has('project_budget_lines')).toBe(false);
    for (const [table, keys] of p5) {
      expect(parsed.get(table)?.columns, table).toEqual(expect.arrayContaining(keys));
    }
    for (const table of Object.keys(DRIZZLE)) {
      const figures = (parsed.get(table)?.columns ?? []).filter(
        (c) => c !== 'fx_rate' && /(_rate|_cost|_pct|_cost_impact_npr)$/.test(c),
      );
      expect(p5.get(table) ?? [], table).toEqual(expect.arrayContaining(figures));
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The migrated schema, written as bos_app.
// ---------------------------------------------------------------------------------------------------------------

let testDb: TestDatabase;
let admin: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
}

/** Runs fn in one transaction as bos_app, with the audit actor and `scope`'s entity set (like withTx). */
async function inTx<T>(scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'system:projects-test', true),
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

async function newScope(): Promise<Scope> {
  return createTenantWithEntity(app);
}

async function staffUser(scope: Scope): Promise<string> {
  return (await createStaffUser(app, scope)).userId;
}

/** A customer party and its customer row (tenant-level), as sales.test.ts makes them. */
async function insertCustomer(scope: Scope): Promise<string> {
  const { partyId } = await createParty(app, { tenantId: scope.tenantId, kind: 'customer' });
  await exec(
    scope,
    `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
     VALUES ($1, $2, $3, 'Acme Pvt. Ltd.', 'acme', 'Durbar Marg 1', 'Kathmandu')`,
    [partyId, scope.tenantId, `CUS-${partyId.slice(0, 8)}`],
  );
  return partyId;
}

/** A draft NPR sales order of `customerPartyId` in `organizationId` (default: the scope's entity). */
async function insertSalesOrder(
  scope: Scope,
  customerPartyId: string,
  organizationId = scope.organizationId,
): Promise<string> {
  const entity = { ...scope, organizationId };
  const opportunityId = await exec(
    entity,
    `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id)
     VALUES ($1, $2, $3, 'Acme website', $4) RETURNING id`,
    [scope.tenantId, organizationId, `DEAL-${randomUUID().slice(0, 8)}`, customerPartyId],
  );
  const quotationId = await exec(
    entity,
    `INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [
      scope.tenantId,
      organizationId,
      `QT-${randomUUID().slice(0, 8)}`,
      customerPartyId,
      opportunityId,
    ],
  );
  const versionId = await exec(
    entity,
    `INSERT INTO app.quotation_versions
       (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
     VALUES ($1, $2, $3, 1, 'NPR', '2026-11-09', '2026-12-09') RETURNING id`,
    [scope.tenantId, organizationId, quotationId],
  );
  return exec(
    entity,
    `INSERT INTO app.sales_orders
       (tenant_id, organization_id, customer_party_id, quotation_id, quotation_version_id, currency,
        subtotal, discount_amount, taxable_amount, tax_amount, total, fx_rate, amount_npr, credit_days)
     VALUES ($1, $2, $3, $4, $5, 'NPR', 1000, 0, 1000, 130, 1130, 1, 1130, 30) RETURNING id`,
    [scope.tenantId, organizationId, customerPartyId, quotationId, versionId],
  );
}

/** A second legal entity of the scope's tenant. */
async function insertEntity(scope: Scope): Promise<string> {
  const id = randomUUID();
  await exec(
    scope,
    `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
     VALUES ($1, $2, $1, $3, $3, $3, false)`,
    [id, scope.tenantId, `E-${id.slice(0, 8)}`],
  );
  return id;
}

interface ProjectOptions {
  customerPartyId: string;
  pmUserId: string;
  salesOrderId?: string | null;
  organizationId?: string;
}

const INSERT_PROJECT = `INSERT INTO app.projects
    (tenant_id, organization_id, code, name, origin, type, customer_party_id, sales_order_id,
     project_manager_user_id, manual_reason)
  VALUES ($1, $2, $3, 'Website rebuild', 'manual', 'software', $4, $5, $6, 'No handover yet') RETURNING id`;

async function insertProject(scope: Scope, o: ProjectOptions): Promise<string> {
  const organizationId = o.organizationId ?? scope.organizationId;
  return exec({ ...scope, organizationId }, INSERT_PROJECT, [
    scope.tenantId,
    organizationId,
    `PRJ-${randomUUID().slice(0, 8)}`,
    o.customerPartyId,
    o.salesOrderId ?? null,
    o.pmUserId,
  ]);
}

/** A project with its customer, PM and (optionally) the customer's sales order. */
async function newProject(scope: Scope, withOrder = false) {
  const customerPartyId = await insertCustomer(scope);
  const pmUserId = await staffUser(scope);
  const salesOrderId = withOrder ? await insertSalesOrder(scope, customerPartyId) : null;
  const projectId = await insertProject(scope, { customerPartyId, pmUserId, salesOrderId });
  return { customerPartyId, pmUserId, salesOrderId, projectId };
}

const CHECK = (constraint: string) => ({ code: '23514', constraint });
const FK = (constraint: string) => ({ code: '23503', constraint });

const INSERT_BUDGET = `INSERT INTO app.project_budgets
    (tenant_id, organization_id, project_id, kind, revision_no, currency, fx_rate, total_amount, total_npr_equiv,
     reason)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`;
const INSERT_LINE = `INSERT INTO app.project_budget_lines
    (tenant_id, organization_id, budget_id, line_no, category, description, amount, npr_equiv)
  VALUES ($1, $2, $3, $4, 'labour', 'Engineering', $5, $6) RETURNING id`;

interface BudgetInput {
  kind?: 'baseline' | 'revision';
  revision?: number;
  currency: string;
  fx: string;
  total: string;
  totalNpr: string;
  lines: [string, string][];
}

/** A draft budget and its lines in one transaction (the sum is checked at commit). */
async function insertBudget(scope: Scope, projectId: string, b: BudgetInput): Promise<string> {
  return inTx(scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(INSERT_BUDGET, [
      scope.tenantId,
      scope.organizationId,
      projectId,
      b.kind ?? 'baseline',
      b.revision ?? 0,
      b.currency,
      b.fx,
      b.total,
      b.totalNpr,
      (b.kind ?? 'baseline') === 'revision' ? 'Scope grew' : null,
    ]);
    const budgetId = rows[0]!.id;
    let n = 1;
    for (const [amount, npr] of b.lines) {
      await c.query(INSERT_LINE, [
        scope.tenantId,
        scope.organizationId,
        budgetId,
        n++,
        amount,
        npr,
      ]);
    }
    return budgetId;
  });
}

/** Approves budget $1 on the evidence of approval request $2 (S1: an approved version names its approved request). */
const APPROVE_BUDGET = `UPDATE app.project_budgets SET status = 'approved', submitted_at = now(), approved_at = now(),
    approval_request_id = $2, version = version + 1 WHERE id = $1`;

/** An approved project_budget request for `budgetId` (raised by a new staff user), as the approvals engine ends it. */
async function budgetApproval(
  scope: Scope,
  budgetId: string,
  facts: Record<string, unknown> = {},
): Promise<string> {
  return insertApprovalRequest(
    scope,
    'project_budget',
    budgetId,
    'approved',
    await staffUser(scope),
    facts,
  );
}

const approve = async (scope: Scope, budgetId: string) =>
  exec(scope, APPROVE_BUDGET, [budgetId, await budgetApproval(scope, budgetId)]);

const NPR_1000: BudgetInput = {
  currency: 'NPR',
  fx: '1',
  total: '1000.00',
  totalNpr: '1000.00',
  lines: [['1000.00', '1000.00']],
};

/** An approved NPR 1,000 baseline of the project. */
async function approvedBaseline(scope: Scope, projectId: string): Promise<string> {
  const budgetId = await insertBudget(scope, projectId, NPR_1000);
  await approve(scope, budgetId);
  return budgetId;
}

/**
 * An approval request of the entity for `documentType`/`documentId` in `status`, on a workflow of that document
 * type (made on first use), as the approvals engine writes it.
 */
async function insertApprovalRequest(
  scope: Scope,
  documentType: string,
  documentId: string,
  status: 'pending' | 'approved' | 'rejected',
  requesterUserId: string,
  facts: Record<string, unknown> = {},
): Promise<string> {
  return inTx(scope, async (c) => {
    const found = await c.query<{ id: string; current_version_id: string }>(
      `SELECT id, current_version_id FROM app.workflow_definitions
        WHERE tenant_id = $1 AND organization_id = $2 AND key = $3`,
      [scope.tenantId, scope.organizationId, documentType],
    );
    let definition = found.rows[0];
    if (definition === undefined) {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
         VALUES ($1, $2, $3, $3, $3) RETURNING id`,
        [scope.tenantId, scope.organizationId, documentType],
      );
      const { rows: versions } = await c.query<{ id: string }>(
        `INSERT INTO app.workflow_versions
           (tenant_id, organization_id, definition_id, version, status, spec, published_at)
         VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now()) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          rows[0]!.id,
          JSON.stringify({ documentType, steps: [], rules: [] }),
        ],
      );
      await c.query('UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2', [
        versions[0]!.id,
        rows[0]!.id,
      ]);
      definition = { id: rows[0]!.id, current_version_id: versions[0]!.id };
    }
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.approval_requests
         (tenant_id, organization_id, definition_id, workflow_version_id, document_type, document_id,
          document_number, title, snapshot, snapshot_sha256, facts, requester_user_id, sod_user_ids, status,
          current_seq, decided_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'DOC-1', 'Decision', '{}'::jsonb, decode(repeat('00', 32), 'hex'),
               $9::jsonb, $7, ARRAY[]::uuid[], $8, 1, CASE WHEN $8 = 'pending' THEN NULL ELSE now() END)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        definition.id,
        definition.current_version_id,
        documentType,
        documentId,
        requesterUserId,
        status,
        JSON.stringify(facts),
      ],
    );
    return rows[0]!.id;
  });
}

/** A transaction held open on its own bos_app connection, with the audit actor and entity set. */
async function openTx(scope: Scope): Promise<{ c: PoolClient; pid: number }> {
  const c = await app.connect();
  await c.query('BEGIN');
  await c.query(
    `SELECT set_config('bos.actor_kind', 'system', true),
            set_config('bos.actor_id', 'system:projects-test', true),
            set_config('bos.correlation_id', $1, true),
            set_config('bos.tenant_id', $2, true),
            set_config('bos.organization_id', $3, true)`,
    [randomUUID(), scope.tenantId, scope.organizationId],
  );
  const { rows } = await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return { c, pid: rows[0]!.pid };
}

/**
 * Runs `statement` on the held transaction `waiter` while `holder` (another held transaction) still has its write
 * uncommitted, checks that the statement waits for a lock, commits `holder`, and returns how the statement ended
 * ('done', or its error). Fails when the statement does not wait: the guard it tests read the row without a lock.
 */
async function racedAfterCommit(
  holder: PoolClient,
  waiter: { c: PoolClient; pid: number },
  statement: string,
  params: unknown[],
): Promise<unknown> {
  let settled = false;
  const outcome = waiter.c.query(statement, params).then(
    () => 'done',
    (error: unknown) => error,
  );
  void outcome.then(() => {
    settled = true;
  });
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { rows } = await admin.query<{ wait_event_type: string | null }>(
      'SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1',
      [waiter.pid],
    );
    if (rows[0]?.wait_event_type === 'Lock') break;
    if (settled) {
      await holder.query('ROLLBACK');
      throw new Error(
        `the statement did not wait for the concurrent write: ${String(await outcome)}`,
      );
    }
    if (Date.now() > deadline)
      throw new Error('the statement neither waited on a lock nor finished');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await holder.query('COMMIT');
  return outcome;
}

/** Waits until the backend `pid` is blocked on a lock; fails if `pending` settles first or nothing waits in 10s. */
async function untilWaiting(pid: number, pending: Promise<unknown>): Promise<void> {
  let settled = false;
  void pending.then(() => {
    settled = true;
  });
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { rows } = await admin.query<{ wait_event_type: string | null }>(
      'SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1',
      [pid],
    );
    if (rows[0]?.wait_event_type === 'Lock') return;
    if (settled) throw new Error(`the statement did not wait: ${String(await pending)}`);
    if (Date.now() > deadline)
      throw new Error('the statement neither waited on a lock nor finished');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Moves a new project, on an approved baseline, through Planned and Active to UAT. */
async function toUat(scope: Scope, projectId: string): Promise<void> {
  await approvedBaseline(scope, projectId);
  await exec(scope, `UPDATE app.projects SET status = 'planned' WHERE id = $1`, [projectId]);
  await exec(
    scope,
    `UPDATE app.projects SET status = 'active', baseline_budget_approved_at = now() WHERE id = $1`,
    [projectId],
  );
  await exec(scope, `UPDATE app.projects SET status = 'uat' WHERE id = $1`, [projectId]);
}

/**
 * Moves a new project through Active to UAT (Completed is reached only from UAT, 0226) and marks every closure item
 * but `uat_signed_off` done.
 */
async function activeProjectReadyToClose(scope: Scope, projectId: string): Promise<void> {
  await toUat(scope, projectId);
  for (const item of projects.PROJECT_CLOSURE_ITEMS.filter((i) => i !== 'uat_signed_off')) {
    await exec(
      scope,
      `INSERT INTO app.project_closure_checklists
         (tenant_id, organization_id, project_id, item, state, completed_at)
       VALUES ($1, $2, $3, $4, 'done', now())`,
      [scope.tenantId, scope.organizationId, projectId, item],
    );
  }
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  admin = new Pool({ connectionString: testDb.adminUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await admin?.end();
  await testDb?.drop();
});

describe('the migrated schema', () => {
  it('passes the strict tenancy check and audits every table', async () => {
    expect(describeViolations(await checkTenancy(admin))).toBe('');
    expect(await checkAudit(admin)).toEqual([]);
    const { rows } = await admin.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'app' AND table_name = ANY($1)`,
      [Object.keys(DRIZZLE)],
    );
    expect(rows).toHaveLength(Object.keys(DRIZZLE).length);
  });
});

describe('customer and entity binding (carry-forward 6)', () => {
  it("refuses a project that names another customer's sales order, and accepts its own", async () => {
    const scope = await newScope();
    const pmUserId = await staffUser(scope);
    const customerA = await insertCustomer(scope);
    const customerB = await insertCustomer(scope);
    const orderOfA = await insertSalesOrder(scope, customerA);
    await expect(
      insertProject(scope, { customerPartyId: customerB, pmUserId, salesOrderId: orderOfA }),
    ).rejects.toMatchObject(FK('projects_sales_order_customer_fk'));
    await expect(
      insertProject(scope, { customerPartyId: customerA, pmUserId, salesOrderId: orderOfA }),
    ).resolves.toMatch(/[0-9a-f-]{36}/);
  });

  it("refuses a handover of another customer's sales order", async () => {
    const scope = await newScope();
    const customerA = await insertCustomer(scope);
    const customerB = await insertCustomer(scope);
    const orderOfA = await insertSalesOrder(scope, customerA);
    const insertHandover = (customer: string) =>
      exec(
        scope,
        `INSERT INTO app.project_handovers (tenant_id, organization_id, sales_order_id, customer_party_id)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [scope.tenantId, scope.organizationId, orderOfA, customer],
      );
    await expect(insertHandover(customerB)).rejects.toMatchObject(
      FK('project_handovers_sales_order_customer_fk'),
    );
    await expect(insertHandover(customerA)).resolves.toMatch(/[0-9a-f-]{36}/);
  });

  it("refuses a project of one entity that names another entity's sales order", async () => {
    const scope = await newScope();
    const otherEntity = await insertEntity(scope);
    const pmUserId = await staffUser(scope);
    const customer = await insertCustomer(scope);
    const orderOfOther = await insertSalesOrder(scope, customer, otherEntity);
    await expect(
      insertProject(scope, { customerPartyId: customer, pmUserId, salesOrderId: orderOfOther }),
    ).rejects.toMatchObject(FK('projects_sales_order_customer_fk'));
  });

  it("refuses a project of another tenant's customer", async () => {
    const scope = await newScope();
    const other = await newScope();
    const pmUserId = await staffUser(scope);
    const foreignCustomer = await insertCustomer(other);
    await expect(
      insertProject(scope, { customerPartyId: foreignCustomer, pmUserId }),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('requires the reason of a manual project and the handover of a handover project', async () => {
    const scope = await newScope();
    const pmUserId = await staffUser(scope);
    const customer = await insertCustomer(scope);
    await expect(
      exec(
        scope,
        `INSERT INTO app.projects (tenant_id, organization_id, code, name, origin, type, customer_party_id,
           project_manager_user_id) VALUES ($1, $2, 'PRJ-X', 'X', 'manual', 'service', $3, $4)`,
        [scope.tenantId, scope.organizationId, customer, pmUserId],
      ),
    ).rejects.toMatchObject(CHECK('projects_manual_reason_check'));
    await expect(
      exec(
        scope,
        `INSERT INTO app.projects (tenant_id, organization_id, code, name, origin, type, customer_party_id,
           project_manager_user_id) VALUES ($1, $2, 'PRJ-Y', 'Y', 'handover', 'service', $3, $4)`,
        [scope.tenantId, scope.organizationId, customer, pmUserId],
      ),
    ).rejects.toMatchObject(CHECK('projects_origin_handover_check'));
  });

  it('links a handover and its project one to one, on one sales order, both sides checked at commit', async () => {
    const scope = await newScope();
    const pmUserId = await staffUser(scope);
    const customer = await insertCustomer(scope);
    const order = await insertSalesOrder(scope, customer);
    const otherOrder = await insertSalesOrder(scope, customer);
    const insertHandover = (salesOrderId: string) =>
      exec(
        scope,
        `INSERT INTO app.project_handovers (tenant_id, organization_id, sales_order_id, customer_party_id)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [scope.tenantId, scope.organizationId, salesOrderId, customer],
      );
    const handover = await insertHandover(order);
    const otherHandover = await insertHandover(otherOrder);
    const INSERT_FROM_HANDOVER = `INSERT INTO app.projects (tenant_id, organization_id, code, name, origin, type,
        customer_party_id, sales_order_id, handover_id, project_manager_user_id)
      VALUES ($1, $2, $3, 'From handover', 'handover', 'service', $4, $5, $6, $7) RETURNING id`;
    const fromHandover = (c: PoolClient, handoverId: string) =>
      c
        .query<{ id: string }>(INSERT_FROM_HANDOVER, [
          scope.tenantId,
          scope.organizationId,
          `PRJ-${randomUUID().slice(0, 8)}`,
          customer,
          order,
          handoverId,
          pmUserId,
        ])
        .then((r) => r.rows[0]!.id);
    const ACCEPT = `UPDATE app.project_handovers SET status = 'accepted', submitted_at = now(), submitted_by = $3,
        decided_at = now(), decided_by = $3, project_id = $2 WHERE id = $1`;

    // A project naming a handover that does not name it back.
    await expect(inTx(scope, (c) => fromHandover(c, handover))).rejects.toMatchObject(
      FK('projects_handover_fk'),
    );
    // Both halves in one transaction.
    const projectId = await inTx(scope, async (c) => {
      const id = await fromHandover(c, handover);
      await c.query(ACCEPT, [handover, id, pmUserId]);
      return id;
    });
    // A manual project of the same order does not name the handover, and a handover of another order may not claim
    // the project. Re-pointing the handover breaks both halves (the project still names it), so either may report.
    const manual = await insertProject(scope, {
      customerPartyId: customer,
      pmUserId,
      salesOrderId: order,
    });
    const repointed = await exec(
      scope,
      'UPDATE app.project_handovers SET project_id = $2 WHERE id = $1',
      [handover, manual],
    ).then(
      () => ({ code: 'none', constraint: 'none' }),
      (error: { code?: string; constraint?: string }) => error,
    );
    expect(repointed.code).toBe('23503');
    expect(['projects_handover_fk', 'project_handovers_project_fk']).toContain(
      repointed.constraint,
    );
    await expect(exec(scope, ACCEPT, [otherHandover, projectId, pmUserId])).rejects.toMatchObject(
      FK('project_handovers_project_fk'),
    );
  });
});

describe('project lifecycle (D-P5-02, D-P5-10)', () => {
  it('moves only along the lifecycle, activates only with an approved baseline, and completes only after the checklist', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const set = (sql: string) =>
      exec(scope, `UPDATE app.projects SET ${sql} WHERE id = $1`, [projectId]);

    await expect(
      set(`status = 'active', baseline_budget_approved_at = now()`),
    ).rejects.toMatchObject(CHECK('projects_transition_check'));
    await set(`status = 'planned'`);
    // The timestamp alone does not activate: an approved baseline budget must exist (D-P5-10).
    await expect(
      set(`status = 'active', baseline_budget_approved_at = now()`),
    ).rejects.toMatchObject(CHECK('projects_activation_check'));
    const draftBaseline = await insertBudget(scope, projectId, NPR_1000);
    await expect(
      set(`status = 'active', baseline_budget_approved_at = now()`),
    ).rejects.toMatchObject(CHECK('projects_activation_check'));
    await approve(scope, draftBaseline);
    await expect(set(`status = 'active'`)).rejects.toMatchObject(
      CHECK('projects_active_budget_check'),
    );
    await set(`status = 'active', baseline_budget_approved_at = now()`);
    await set(`status = 'on_hold', held_at = now(), hold_reason = 'Customer site closed'`);
    await set(`status = 'active', held_at = NULL`);
    // Completion goes through UAT (0226): never straight from Active.
    await expect(set(`status = 'completed', completed_at = now()`)).rejects.toMatchObject(
      CHECK('projects_transition_check'),
    );
    await set(`status = 'uat'`);
    await expect(set(`status = 'completed', completed_at = now()`)).rejects.toMatchObject(
      CHECK('projects_closure_check'),
    );

    for (const item of projects.PROJECT_CLOSURE_ITEMS) {
      await exec(
        scope,
        `INSERT INTO app.project_closure_checklists
           (tenant_id, organization_id, project_id, item, state, completed_at)
         VALUES ($1, $2, $3, $4, 'done', now())`,
        [scope.tenantId, scope.organizationId, projectId, item],
      );
    }
    await set(`status = 'completed', completed_at = now()`);
    await expect(set(`status = 'active', completed_at = NULL`)).rejects.toMatchObject(
      CHECK('projects_transition_check'),
    );
    // Nothing on a completed project's checklist changes after.
    const completed = CHECK('project_closure_checklists_completed_check');
    await expect(
      exec(
        scope,
        `UPDATE app.project_closure_checklists SET state = 'open', completed_at = NULL
          WHERE project_id = $1 AND item = 'billing_complete'`,
        [projectId],
      ),
    ).rejects.toMatchObject(completed);
    await expect(
      exec(scope, 'DELETE FROM app.project_closure_checklists WHERE project_id = $1', [projectId]),
    ).rejects.toMatchObject(completed);
  });

  it('starts every project as a draft, and re-activates from hold only with an approved baseline', async () => {
    const scope = await newScope();
    const customer = await insertCustomer(scope);
    const pmUserId = await staffUser(scope);
    for (const [status, extra] of [
      ['active', 'now()'],
      ['completed', 'now()'],
      ['planned', 'NULL'],
    ] as const) {
      await expect(
        exec(
          scope,
          `INSERT INTO app.projects (tenant_id, organization_id, code, name, origin, type, customer_party_id,
             project_manager_user_id, manual_reason, status, baseline_budget_approved_at, completed_at)
           VALUES ($1, $2, $3, 'X', 'manual', 'service', $4, $5, 'No handover', $6, ${extra},
                   ${status === 'completed' ? 'now()' : 'NULL'})`,
          [scope.tenantId, scope.organizationId, `PRJ-${status}`, customer, pmUserId, status],
        ),
        status,
      ).rejects.toMatchObject(CHECK('projects_transition_check'));
    }

    const { projectId } = await newProject(scope);
    const set = (sql: string) =>
      exec(scope, `UPDATE app.projects SET ${sql} WHERE id = $1`, [projectId]);
    await set(`status = 'planned'`);
    await set(`status = 'on_hold', held_at = now(), hold_reason = 'Waiting for site access'`);
    await expect(
      set(`status = 'active', held_at = NULL, baseline_budget_approved_at = now()`),
    ).rejects.toMatchObject(CHECK('projects_activation_check'));
    await approvedBaseline(scope, projectId);
    await set(`status = 'active', held_at = NULL, baseline_budget_approved_at = now()`);
  });

  it('refuses a checklist reopen that waited for a concurrent completion (serialised on the project row)', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    await toUat(scope, projectId);
    for (const item of projects.PROJECT_CLOSURE_ITEMS) {
      await exec(
        scope,
        `INSERT INTO app.project_closure_checklists
           (tenant_id, organization_id, project_id, item, state, completed_at)
         VALUES ($1, $2, $3, $4, 'done', now())`,
        [scope.tenantId, scope.organizationId, projectId, item],
      );
    }
    const completer = await openTx(scope);
    const reopener = await openTx(scope);
    try {
      await completer.c.query(
        `UPDATE app.projects SET status = 'completed', completed_at = now() WHERE id = $1`,
        [projectId],
      );
      const outcome = await racedAfterCommit(
        completer.c,
        reopener,
        `UPDATE app.project_closure_checklists SET state = 'open', completed_at = NULL
          WHERE project_id = $1 AND item = 'billing_complete'`,
        [projectId],
      );
      expect(outcome).toMatchObject(CHECK('project_closure_checklists_completed_check'));
    } finally {
      completer.c.release(true);
      reopener.c.release(true);
    }
    const { rows } = await admin.query<{ state: string }>(
      `SELECT state FROM app.project_closure_checklists WHERE project_id = $1 AND item = 'billing_complete'`,
      [projectId],
    );
    expect(rows).toEqual([{ state: 'done' }]);
  });

  it('completes without waiting on a checklist row a writer holds, and the writer then fails (S2, no deadlock)', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    await toUat(scope, projectId);
    for (const item of projects.PROJECT_CLOSURE_ITEMS) {
      await exec(
        scope,
        `INSERT INTO app.project_closure_checklists
           (tenant_id, organization_id, project_id, item, state, completed_at)
         VALUES ($1, $2, $3, $4, 'done', now())`,
        [scope.tenantId, scope.organizationId, projectId, item],
      );
    }
    const editor = await openTx(scope);
    const completer = await openTx(scope);
    try {
      // The editor holds its checklist row, as an UPDATE does when its BEFORE trigger asks for the project row.
      await editor.c.query(
        `SELECT 1 FROM app.project_closure_checklists WHERE project_id = $1 AND item = 'billing_complete'
           FOR UPDATE`,
        [projectId],
      );
      // The completion takes no checklist row lock, so it does not wait for the editor (it used to wait here, and
      // the editor's next write then waited for the project row: a deadlock).
      await completer.c.query(`SET LOCAL lock_timeout = '2s'`);
      await completer.c.query(
        `UPDATE app.projects SET status = 'completed', completed_at = now() WHERE id = $1`,
        [projectId],
      );
      const outcome = await racedAfterCommit(
        completer.c,
        editor,
        `UPDATE app.project_closure_checklists SET state = 'open', completed_at = NULL
          WHERE project_id = $1 AND item = 'billing_complete'`,
        [projectId],
      );
      expect(outcome).toMatchObject(CHECK('project_closure_checklists_completed_check'));
    } finally {
      editor.c.release(true);
      completer.c.release(true);
    }
    const { rows } = await admin.query<{ state: string; status: string }>(
      `SELECT c.state, p.status FROM app.project_closure_checklists c JOIN app.projects p ON p.id = c.project_id
        WHERE c.project_id = $1 AND c.item = 'billing_complete'`,
      [projectId],
    );
    expect(rows).toEqual([{ state: 'done', status: 'completed' }]);
  });

  it('refuses a waived closure item without its approved waiver', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    await expect(
      exec(
        scope,
        `INSERT INTO app.project_closure_checklists
           (tenant_id, organization_id, project_id, item, state, completed_at)
         VALUES ($1, $2, $3, 'uat_signed_off', 'waived', now())`,
        [scope.tenantId, scope.organizationId, projectId],
      ),
    ).rejects.toMatchObject(CHECK('project_closure_checklists_waiver_check'));
  });

  it('refuses a checklist row whose project its guard cannot find, as when one statement writes the project after it (X3)', async () => {
    const scope = await newScope();
    const { customerPartyId, pmUserId } = await newProject(scope);
    const projectId = randomUUID();
    // The unreferenced WITH runs after the main INSERT, so the row's guard runs before its project exists; the FK is
    // checked only at the end of the statement, when it does.
    await expect(
      exec(
        scope,
        `WITH p AS (
           INSERT INTO app.projects
             (id, tenant_id, organization_id, code, name, origin, type, customer_party_id, project_manager_user_id,
              manual_reason)
           VALUES ($3, $1, $2, $4, 'Website rebuild', 'manual', 'software', $5, $6, 'No handover yet'))
         INSERT INTO app.project_closure_checklists (tenant_id, organization_id, project_id, item)
         VALUES ($1, $2, $3, 'billing_complete')`,
        [
          scope.tenantId,
          scope.organizationId,
          projectId,
          `PRJ-${projectId.slice(0, 8)}`,
          customerPartyId,
          pmUserId,
        ],
      ),
    ).rejects.toMatchObject(CHECK('project_closure_checklists_project_missing_check'));
    const { rows } = await admin.query('SELECT 1 FROM app.projects WHERE id = $1', [projectId]);
    expect(rows).toEqual([]);
  });
});

describe('the eight-status lifecycle (0226, D-P5-02, D-P5-10)', () => {
  /** Cancels a project on approval request $2 (an approved project_cancellation request of the project). */
  const CANCEL = `status = 'cancelled', cancelled_at = now(), cancel_reason = 'Customer withdrew the order',
      cancel_approval_request_id = $2`;
  const PLANNED = `status = 'planned'`;
  const ACTIVE = `status = 'active', baseline_budget_approved_at = now()`;

  /** An approved project_cancellation request of the project, as the approvals engine ends it. */
  const cancellation = async (scope: Scope, projectId: string) =>
    insertApprovalRequest(
      scope,
      'project_cancellation',
      projectId,
      'approved',
      await staffUser(scope),
    );

  /** `UPDATE app.projects SET <sql> WHERE id = $1`, with `params` as $2... */
  const updater =
    (scope: Scope, projectId: string) =>
    (sql: string, params: unknown[] = []) =>
      exec(scope, `UPDATE app.projects SET ${sql} WHERE id = $1`, [projectId, ...params]);

  const closureItem = (scope: Scope, projectId: string, item: string) =>
    exec(
      scope,
      `INSERT INTO app.project_closure_checklists
         (tenant_id, organization_id, project_id, item, state, completed_at)
       VALUES ($1, $2, $3, $4, 'done', now())`,
      [scope.tenantId, scope.organizationId, projectId, item],
    );

  it('makes every move of the table, cancellation from each open status included', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const set = updater(scope, projectId);
    await approvedBaseline(scope, projectId);
    await set(PLANNED);
    await set(`status = 'on_hold', held_at = now(), hold_reason = 'Waiting for site access'`);
    await set(`status = 'active', held_at = NULL, baseline_budget_approved_at = now()`);
    await set(`status = 'on_hold', held_at = now(), hold_reason = 'Customer site closed'`);
    await set(`status = 'active', held_at = NULL`);
    await set(`status = 'awaiting_customer'`);
    await set(`status = 'active'`);
    await set(`status = 'uat'`);
    await set(`status = 'active'`);
    await set(`status = 'uat'`);
    for (const item of projects.PROJECT_CLOSURE_ITEMS) await closureItem(scope, projectId, item);
    await set(`status = 'completed', completed_at = now()`);

    const direct = (await newProject(scope)).projectId;
    await approvedBaseline(scope, direct);
    await updater(scope, direct)(PLANNED);
    await updater(scope, direct)(ACTIVE);

    const toCancel: [string, string[]][] = [
      ['draft', []],
      ['planned', [PLANNED]],
      ['active', [PLANNED, ACTIVE]],
      ['on_hold', [PLANNED, `status = 'on_hold', held_at = now(), hold_reason = 'Paused'`]],
      ['awaiting_customer', [PLANNED, ACTIVE, `status = 'awaiting_customer'`]],
    ];
    for (const [from, path] of toCancel) {
      const p = (await newProject(scope)).projectId;
      await approvedBaseline(scope, p);
      const setP = updater(scope, p);
      for (const step of path) await setP(step);
      const requestId = await cancellation(scope, p);
      if (from === 'on_hold') {
        // X1: leaving On hold for Cancelled clears held_at and hold_reason in the same UPDATE.
        await expect(setP(CANCEL, [requestId]), from).rejects.toMatchObject(
          CHECK('projects_hold_check'),
        );
        await setP(`${CANCEL}, held_at = NULL, hold_reason = NULL`, [requestId]);
      } else {
        await setP(CANCEL, [requestId]);
      }
    }
    const { rows } = await admin.query<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM app.projects WHERE tenant_id = $1 GROUP BY status ORDER BY status`,
      [scope.tenantId],
    );
    expect(rows).toEqual([
      { status: 'active', n: 1 },
      { status: 'cancelled', n: 5 },
      { status: 'completed', n: 1 },
    ]);
  });

  it('refuses every other move: active -> completed, uat -> on_hold, anything out of completed or cancelled', async () => {
    const scope = await newScope();
    const transition = CHECK('projects_transition_check');
    const { projectId } = await newProject(scope);
    const set = updater(scope, projectId);
    await activeProjectReadyToClose(scope, projectId);
    await closureItem(scope, projectId, 'uat_signed_off');
    // In UAT: no hold, no wait on the customer and no cancellation (revert to Active first).
    for (const to of ['on_hold', 'awaiting_customer', 'cancelled', 'planned', 'draft']) {
      await expect(set(`status = $2`, [to]), `uat -> ${to}`).rejects.toMatchObject(transition);
    }
    await set(`status = 'active'`);
    // Every closure item is done, and Active still cannot complete: completion goes through UAT.
    await expect(set(`status = 'completed', completed_at = now()`)).rejects.toMatchObject(
      transition,
    );
    await set(`status = 'awaiting_customer'`);
    for (const to of ['uat', 'on_hold', 'completed', 'planned']) {
      await expect(set(`status = $2`, [to]), `awaiting_customer -> ${to}`).rejects.toMatchObject(
        transition,
      );
    }
    await set(`status = 'active'`);
    await set(`status = 'uat'`);
    await set(`status = 'completed', completed_at = now()`);
    for (const to of projects.PROJECT_STATUSES.filter((s) => s !== 'completed')) {
      await expect(set(`status = $2`, [to]), `completed -> ${to}`).rejects.toMatchObject(
        transition,
      );
    }

    const cancelled = (await newProject(scope)).projectId;
    const setCancelled = updater(scope, cancelled);
    await setCancelled(CANCEL, [await cancellation(scope, cancelled)]);
    for (const to of projects.PROJECT_STATUSES.filter((s) => s !== 'cancelled')) {
      await expect(setCancelled(`status = $2`, [to]), `cancelled -> ${to}`).rejects.toMatchObject(
        transition,
      );
    }
  });

  it('completes from UAT only with the five closure rows done and no open critical observation', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    await toUat(scope, projectId);
    const complete = () => updater(scope, projectId)(`status = 'completed', completed_at = now()`);
    await expect(complete()).rejects.toMatchObject(CHECK('projects_closure_check'));
    const [last, ...first] = [...projects.PROJECT_CLOSURE_ITEMS].reverse();
    for (const item of first) await closureItem(scope, projectId, item);
    await expect(complete()).rejects.toMatchObject(CHECK('projects_closure_check'));
    await closureItem(scope, projectId, last!);

    const sessionId = await exec(
      scope,
      `INSERT INTO app.uat_sessions (tenant_id, organization_id, project_id, title)
       VALUES ($1, $2, $3, 'Release 1 acceptance') RETURNING id`,
      [scope.tenantId, scope.organizationId, projectId],
    );
    const observationId = await exec(
      scope,
      `INSERT INTO app.uat_observations (tenant_id, organization_id, uat_session_id, severity, description)
       VALUES ($1, $2, $3, 'critical', 'Invoice totals do not match') RETURNING id`,
      [scope.tenantId, scope.organizationId, sessionId],
    );
    await expect(complete()).rejects.toMatchObject(CHECK('projects_uat_blocker_check'));
    await exec(scope, `UPDATE app.uat_observations SET status = 'fixed' WHERE id = $1`, [
      observationId,
    ]);
    await complete();
    const { rows } = await admin.query<{ status: string }>(
      'SELECT status FROM app.projects WHERE id = $1',
      [projectId],
    );
    expect(rows).toEqual([{ status: 'completed' }]);
  });

  it('keeps the approved baseline in every status reached through Active (D-P5-10)', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const set = updater(scope, projectId);
    const budget = CHECK('projects_active_budget_check');
    await set(PLANNED);
    await expect(set(ACTIVE)).rejects.toMatchObject(CHECK('projects_activation_check'));
    await approvedBaseline(scope, projectId);
    await set(ACTIVE);
    for (const to of ['awaiting_customer', 'uat']) {
      await expect(
        set(`status = $2, baseline_budget_approved_at = NULL`, [to]),
        to,
      ).rejects.toMatchObject(budget);
    }
    await set(`status = 'uat'`);
    await expect(
      set(`status = 'active', baseline_budget_approved_at = NULL`),
    ).rejects.toMatchObject(budget);
    await set(`status = 'active'`);
    await set(`status = 'awaiting_customer'`);
    await expect(set(`baseline_budget_approved_at = NULL`)).rejects.toMatchObject(budget);
  });

  it('starts every plan at version 1 and never below', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const { rows } = await admin.query<{ plan_version: number }>(
      'SELECT plan_version FROM app.projects WHERE id = $1',
      [projectId],
    );
    expect(rows).toEqual([{ plan_version: 1 }]);
    await expect(updater(scope, projectId)('plan_version = 0')).rejects.toMatchObject(
      CHECK('projects_plan_version_check'),
    );
    await updater(scope, projectId)('plan_version = plan_version + 1');
  });

  it('cancels only with when, why and the approval request (projects_cancelled_check)', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const set = updater(scope, projectId);
    const requestId = await cancellation(scope, projectId);
    const refused: [string, string, unknown[]][] = [
      [
        'no cancelled_at',
        `status = 'cancelled', cancel_reason = 'Customer withdrew', cancel_approval_request_id = $2`,
        [requestId],
      ],
      [
        'no reason',
        `status = 'cancelled', cancelled_at = now(), cancel_approval_request_id = $2`,
        [requestId],
      ],
      [
        'a blank reason',
        `status = 'cancelled', cancelled_at = now(), cancel_reason = '  ', cancel_approval_request_id = $2`,
        [requestId],
      ],
      [
        'no approval request',
        `status = 'cancelled', cancelled_at = now(), cancel_reason = 'Customer withdrew'`,
        [],
      ],
      ['cancelled_at on a live project', 'cancelled_at = now()', []],
    ];
    for (const [label, sql, params] of refused) {
      await expect(set(sql, params), label).rejects.toMatchObject(
        CHECK('projects_cancelled_check'),
      );
    }
    await expect(set(CANCEL, [randomUUID()])).rejects.toMatchObject(
      FK('projects_cancel_approval_request_fk'),
    );
    await set(CANCEL, [requestId]);
    const { rows } = await admin.query(
      `SELECT status, cancel_reason, cancel_approval_request_id, cancelled_at IS NOT NULL AS stamped
         FROM app.projects WHERE id = $1`,
      [projectId],
    );
    expect(rows).toEqual([
      {
        status: 'cancelled',
        cancel_reason: 'Customer withdrew the order',
        cancel_approval_request_id: requestId,
        stamped: true,
      },
    ]);
  });

  it('cancels, at commit, only on an approved project_cancellation request of the project (projects_cancel_approval_check)', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const set = updater(scope, projectId);
    const requester = await staffUser(scope);
    const pending = await insertApprovalRequest(
      scope,
      'project_cancellation',
      projectId,
      'pending',
      requester,
    );
    const refused: [string, string][] = [
      ['a pending request', pending],
      [
        'a rejected request',
        await insertApprovalRequest(
          scope,
          'project_cancellation',
          projectId,
          'rejected',
          requester,
        ),
      ],
      [
        'an approved request of another project',
        await insertApprovalRequest(
          scope,
          'project_cancellation',
          randomUUID(),
          'approved',
          requester,
        ),
      ],
      [
        'an approved request of another document type',
        await insertApprovalRequest(scope, 'change_request', projectId, 'approved', requester),
      ],
    ];
    const notApproved = CHECK('projects_cancel_approval_check');
    for (const [label, requestId] of refused) {
      await expect(set(CANCEL, [requestId]), label).rejects.toMatchObject(notApproved);
    }

    // Deferred: the UPDATE itself goes through, and the transaction fails at COMMIT.
    const { c } = await openTx(scope);
    try {
      await expect(
        c.query(`UPDATE app.projects SET ${CANCEL} WHERE id = $1`, [projectId, pending]),
      ).resolves.toMatchObject({ rowCount: 1 });
      await expect(c.query('COMMIT')).rejects.toMatchObject(notApproved);
    } finally {
      c.release();
    }
    const status = async () =>
      (
        await admin.query<{ status: string }>('SELECT status FROM app.projects WHERE id = $1', [
          projectId,
        ])
      ).rows[0]?.status;
    expect(await status()).toBe('draft');

    await set(CANCEL, [await cancellation(scope, projectId)]);
    expect(await status()).toBe('cancelled');
    // Every later write of the cancelled project is checked again, so it cannot be re-pointed at other evidence.
    await expect(set('cancel_approval_request_id = $2', [refused[3]![1]])).rejects.toMatchObject(
      notApproved,
    );
  });

  it('never changes or deletes an approved project_cancellation request (0226)', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const requestId = await cancellation(scope, projectId);
    await updater(scope, projectId)(CANCEL, [requestId]);
    const immutable = CHECK('approval_requests_project_cancellation_immutable_check');
    for (const sql of [
      `UPDATE app.approval_requests SET status = 'cancelled' WHERE id = $1`,
      `UPDATE app.approval_requests SET document_id = gen_random_uuid() WHERE id = $1`,
      `UPDATE app.approval_requests SET facts = '{"projectId": "x"}'::jsonb WHERE id = $1`,
      'DELETE FROM app.approval_requests WHERE id = $1',
    ]) {
      await expect(exec(scope, sql, [requestId]), sql).rejects.toMatchObject(immutable);
    }
  });
});

describe('waivers rest on an approved decision (D-P5-12)', () => {
  async function setup() {
    const scope = await newScope();
    const { projectId, pmUserId } = await newProject(scope);
    const session = (project: string) =>
      exec(
        scope,
        `INSERT INTO app.uat_sessions (tenant_id, organization_id, project_id, title)
         VALUES ($1, $2, $3, 'Release 1 acceptance') RETURNING id`,
        [scope.tenantId, scope.organizationId, project],
      );
    /** An open critical observation of the session. */
    const observation = (sessionId: string) =>
      exec(
        scope,
        `INSERT INTO app.uat_observations (tenant_id, organization_id, uat_session_id, severity, description)
         VALUES ($1, $2, $3, 'critical', 'Invoice totals do not match') RETURNING id`,
        [scope.tenantId, scope.organizationId, sessionId],
      );
    const ADD_MEMBER = `INSERT INTO app.uat_waiver_observations
        (tenant_id, organization_id, uat_session_id, waiver_id, observation_id) VALUES ($1, $2, $3, $4, $5)`;
    /** A pending waiver covering `observationIds` (default: one new critical observation of the session). */
    const waiver = async (project: string, sessionId: string, observationIds?: string[]) => {
      const covered = observationIds ?? [await observation(sessionId)];
      return inTx(scope, async (c) => {
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO app.uat_waivers (tenant_id, organization_id, project_id, uat_session_id, reason, amount_npr,
             critical_count, requested_by)
           VALUES ($1, $2, $3, $4, 'Go live with a workaround', 50000, $5, $6) RETURNING id`,
          [scope.tenantId, scope.organizationId, project, sessionId, covered.length, pmUserId],
        );
        for (const observationId of covered) {
          await c.query(ADD_MEMBER, [
            scope.tenantId,
            scope.organizationId,
            sessionId,
            rows[0]!.id,
            observationId,
          ]);
        }
        return rows[0]!.id;
      });
    };
    const request = (documentType: string, documentId: string, status: 'pending' | 'approved') =>
      insertApprovalRequest(scope, documentType, documentId, status, pmUserId);
    const APPROVE_WAIVER = `UPDATE app.uat_waivers SET status = 'approved', decided_at = now(),
        approval_request_id = $2 WHERE id = $1`;
    /** A waiver approved properly: its own approved uat_waiver request. */
    const approvedWaiver = async (
      project: string,
      sessionId: string,
      observationIds?: string[],
    ) => {
      const waiverId = await waiver(project, sessionId, observationIds);
      const requestId = await request('uat_waiver', waiverId, 'approved');
      await exec(scope, APPROVE_WAIVER, [waiverId, requestId]);
      return { waiverId, requestId };
    };
    const sessionId = await session(projectId);
    return {
      scope,
      projectId,
      sessionId,
      session,
      observation,
      waiver,
      request,
      approvedWaiver,
      ADD_MEMBER,
      APPROVE_WAIVER,
    };
  }

  it('approves a waiver only with its own approved uat_waiver request, which then never changes', async () => {
    const { scope, sessionId, projectId, waiver, request, APPROVE_WAIVER } = await setup();
    const waiverId = await waiver(projectId, sessionId);
    const otherWaiver = await waiver(projectId, sessionId);
    const approval = CHECK('uat_waivers_approval_check');
    for (const requestId of [
      await request('uat_waiver', waiverId, 'pending'),
      await request('project_budget', waiverId, 'approved'),
      await request('uat_waiver', otherWaiver, 'approved'),
    ]) {
      await expect(exec(scope, APPROVE_WAIVER, [waiverId, requestId])).rejects.toMatchObject(
        approval,
      );
    }
    await expect(
      exec(
        scope,
        `UPDATE app.uat_waivers SET status = 'approved', decided_at = now() WHERE id = $1`,
        [waiverId],
      ),
    ).rejects.toMatchObject(CHECK('uat_waivers_approved_check'));

    const requestId = await request('uat_waiver', waiverId, 'approved');
    await exec(scope, APPROVE_WAIVER, [waiverId, requestId]);
    await expect(
      exec(
        scope,
        `UPDATE app.uat_waivers SET status = 'withdrawn', decided_at = NULL WHERE id = $1`,
        [waiverId],
      ),
    ).rejects.toMatchObject(CHECK('uat_waivers_immutable_check'));
    await expect(
      exec(scope, `UPDATE app.approval_requests SET status = 'cancelled' WHERE id = $1`, [
        requestId,
      ]),
    ).rejects.toMatchObject(CHECK('approval_requests_uat_waiver_immutable_check'));
    await expect(
      exec(scope, `UPDATE app.approval_requests SET document_id = $2 WHERE id = $1`, [
        requestId,
        otherWaiver,
      ]),
    ).rejects.toMatchObject(CHECK('approval_requests_uat_waiver_immutable_check'));
  });

  it("waives an observation only by an approved waiver of the observation's session", async () => {
    const { scope, sessionId, projectId, observation, waiver, approvedWaiver } = await setup();
    const observationId = await observation(sessionId);
    const waive = (waiverId: string) =>
      exec(
        scope,
        `UPDATE app.uat_observations SET status = 'waived', waiver_id = $2 WHERE id = $1`,
        [observationId, waiverId],
      );
    await expect(waive(await waiver(projectId, sessionId, [observationId]))).rejects.toMatchObject(
      CHECK('uat_observations_waiver_approval_check'),
    );
    const { waiverId } = await approvedWaiver(projectId, sessionId, [observationId]);
    await expect(waive(waiverId)).resolves.toBe('');
  });

  it('waives only the observations its approved waiver covers (S3)', async () => {
    const { scope, sessionId, projectId, observation, approvedWaiver } = await setup();
    const covered = await observation(sessionId);
    const notCovered = await observation(sessionId);
    const { waiverId } = await approvedWaiver(projectId, sessionId, [covered]);
    const waive = (observationId: string) =>
      exec(
        scope,
        `UPDATE app.uat_observations SET status = 'waived', waiver_id = $2 WHERE id = $1`,
        [observationId, waiverId],
      );
    // The same approved waiver of the same session: before S3 this passed for any observation of the session.
    await expect(waive(notCovered)).rejects.toMatchObject(
      CHECK('uat_observations_waiver_member_check'),
    );
    await expect(waive(covered)).resolves.toBe('');
  });

  it('freezes the observations a waiver covers once it names its request, and approves it only with all of them (S3)', async () => {
    const {
      scope,
      sessionId,
      projectId,
      observation,
      waiver,
      request,
      ADD_MEMBER,
      APPROVE_WAIVER,
    } = await setup();
    const frozen = CHECK('uat_waiver_observations_frozen_check');
    const first = await observation(sessionId);
    const second = await observation(sessionId);
    const waiverId = await waiver(projectId, sessionId, [first]);
    const add = (observationId: string) =>
      exec(scope, ADD_MEMBER, [
        scope.tenantId,
        scope.organizationId,
        sessionId,
        waiverId,
        observationId,
      ]);
    const remove = (observationId: string) =>
      exec(
        scope,
        'DELETE FROM app.uat_waiver_observations WHERE waiver_id = $1 AND observation_id = $2',
        [waiverId, observationId],
      );
    // While it is a draft (no request yet) its list may change.
    await add(second);
    await remove(second);
    // An approval with a list other than critical_count observations is refused.
    await add(second);
    const requestId = await request('uat_waiver', waiverId, 'approved');
    await expect(exec(scope, APPROVE_WAIVER, [waiverId, requestId])).rejects.toMatchObject(
      CHECK('uat_waivers_observations_check'),
    );
    await remove(second);
    // Submitted (it names its request): the list is frozen, and the request cannot be cleared to unfreeze it.
    await exec(scope, 'UPDATE app.uat_waivers SET approval_request_id = $2 WHERE id = $1', [
      waiverId,
      await request('uat_waiver', waiverId, 'pending'),
    ]);
    await expect(add(second)).rejects.toMatchObject(frozen);
    await expect(remove(first)).rejects.toMatchObject(frozen);
    await expect(
      exec(
        scope,
        'UPDATE app.uat_waiver_observations SET observation_id = $2 WHERE waiver_id = $1',
        [waiverId, second],
      ),
    ).rejects.toMatchObject(frozen);
    await expect(
      exec(scope, 'UPDATE app.uat_waivers SET approval_request_id = NULL WHERE id = $1', [
        waiverId,
      ]),
    ).rejects.toMatchObject(CHECK('uat_waivers_immutable_check'));
  });

  it('waives only the UAT closure item; the other four have no waiver (S3, D-P5-12)', async () => {
    const { scope, sessionId, projectId, approvedWaiver } = await setup();
    const { requestId } = await approvedWaiver(projectId, sessionId);
    // A valid approved uat_waiver request of a waiver of this very project: only the item decides.
    for (const item of projects.PROJECT_CLOSURE_ITEMS.filter((i) => i !== 'uat_signed_off')) {
      await expect(
        exec(
          scope,
          `INSERT INTO app.project_closure_checklists
             (tenant_id, organization_id, project_id, item, state, waiver_approval_request_id, completed_at)
           VALUES ($1, $2, $3, $4, 'waived', $5, now())`,
          [scope.tenantId, scope.organizationId, projectId, item, requestId],
        ),
        item,
      ).rejects.toMatchObject(CHECK('project_closure_checklists_waivable_check'));
    }
  });

  it('waives a closure item only by the approved uat_waiver request of an approved waiver of its project', async () => {
    const { scope, sessionId, projectId, session, observation, waiver, request, approvedWaiver } =
      await setup();
    const waiveItem = (requestId: string) =>
      exec(
        scope,
        `INSERT INTO app.project_closure_checklists
           (tenant_id, organization_id, project_id, item, state, waiver_approval_request_id, completed_at)
         VALUES ($1, $2, $3, 'uat_signed_off', 'waived', $4, now())`,
        [scope.tenantId, scope.organizationId, projectId, requestId],
      );
    const other = await newProject(scope);
    const otherApproved = await approvedWaiver(other.projectId, await session(other.projectId));
    const pendingWaiver = await waiver(projectId, sessionId);
    // No critical observation of the project may stay open for the item (W3): only the request is under test here.
    await exec(
      scope,
      `UPDATE app.uat_observations SET status = 'fixed' WHERE uat_session_id = $1 AND status = 'open'`,
      [sessionId],
    );
    const refused = CHECK('project_closure_checklists_waiver_approval_check');
    for (const requestId of [
      await request('uat_waiver', pendingWaiver, 'pending'),
      await request('project_budget', projectId, 'approved'),
      otherApproved.requestId,
    ]) {
      await expect(waiveItem(requestId)).rejects.toMatchObject(refused);
    }
    const covered = await observation(sessionId);
    const { waiverId, requestId } = await approvedWaiver(projectId, sessionId, [covered]);
    await exec(
      scope,
      `UPDATE app.uat_observations SET status = 'waived', waiver_id = $2 WHERE id = $1`,
      [covered, waiverId],
    );
    await expect(waiveItem(requestId)).resolves.toBe('');
  });

  it('serialises membership writers of one waiver on its row, so a submission does not deadlock with them (W1)', async () => {
    const { scope, sessionId, projectId, observation, request, ADD_MEMBER } = await setup();
    const first = await observation(sessionId);
    const second = await observation(sessionId);
    const waiverId = await exec(
      scope,
      `INSERT INTO app.uat_waivers (tenant_id, organization_id, project_id, uat_session_id, reason, amount_npr,
         critical_count, requested_by)
       VALUES ($1, $2, $3, $4, 'Go live with a workaround', 50000, 1, $5) RETURNING id`,
      [scope.tenantId, scope.organizationId, projectId, sessionId, await staffUser(scope)],
    );
    const requestId = await request('uat_waiver', waiverId, 'pending');
    const submitter = await openTx(scope);
    const adder = await openTx(scope);
    try {
      // The submitter adds its member (holding the waiver row and its tenant's audit lock) ...
      await submitter.c.query(ADD_MEMBER, [
        scope.tenantId,
        scope.organizationId,
        sessionId,
        waiverId,
        first,
      ]);
      // ... another transaction adds a member of the same waiver and waits ...
      const added = adder.c
        .query(ADD_MEMBER, [scope.tenantId, scope.organizationId, sessionId, waiverId, second])
        .then(
          () => 'done',
          (error: unknown) => error,
        );
      await untilWaiting(adder.pid, added);
      // ... and the submitter names the request and commits. Under FOR SHARE both held the waiver: the submitter
      // waited for the adder's share lock and the adder for the submitter's audit lock, so Postgres aborted one (40P01).
      const submitted = await submitter.c
        .query('UPDATE app.uat_waivers SET approval_request_id = $2 WHERE id = $1', [
          waiverId,
          requestId,
        ])
        .then(() => submitter.c.query('COMMIT'))
        .then(
          () => 'done',
          (error: unknown) => error,
        );
      expect(submitted).toBe('done');
      expect(await added).toMatchObject(CHECK('uat_waiver_observations_frozen_check'));
    } finally {
      submitter.c.release(true);
      adder.c.release(true);
    }
    const { rows } = await admin.query<{ observation_id: string; approval_request_id: string }>(
      `SELECT m.observation_id, w.approval_request_id FROM app.uat_waiver_observations m
         JOIN app.uat_waivers w ON w.id = m.waiver_id WHERE m.waiver_id = $1`,
      [waiverId],
    );
    expect(rows).toEqual([{ observation_id: first, approval_request_id: requestId }]);
  });

  it('submits a waiver only with exactly critical_count observations, and freezes the count from then on (W2)', async () => {
    const { scope, sessionId, projectId, observation, waiver, request } = await setup();
    const waiverId = await waiver(projectId, sessionId, [await observation(sessionId)]);
    const requestId = await request('uat_waiver', waiverId, 'pending');
    const submit = () =>
      exec(scope, 'UPDATE app.uat_waivers SET approval_request_id = $2 WHERE id = $1', [
        waiverId,
        requestId,
      ]);
    // One observation listed, two counted: refused when submitted, not only later at approval.
    await exec(scope, 'UPDATE app.uat_waivers SET critical_count = 2 WHERE id = $1', [waiverId]);
    await expect(submit()).rejects.toMatchObject(CHECK('uat_waivers_observations_check'));
    await exec(scope, 'UPDATE app.uat_waivers SET critical_count = 1 WHERE id = $1', [waiverId]);
    await submit();
    // Submitted: the count is frozen with the list it describes.
    await expect(
      exec(scope, 'UPDATE app.uat_waivers SET critical_count = 2 WHERE id = $1', [waiverId]),
    ).rejects.toMatchObject(CHECK('uat_waivers_immutable_check'));
  });

  it('completes a project only when no critical observation is open, a partial waiver not enough (W3)', async () => {
    const { scope, sessionId, projectId, session, observation, approvedWaiver } = await setup();
    await activeProjectReadyToClose(scope, projectId);
    const a = await observation(sessionId);
    const b = await observation(sessionId);
    const { waiverId, requestId } = await approvedWaiver(projectId, sessionId, [a]);
    await exec(
      scope,
      `UPDATE app.uat_observations SET status = 'waived', waiver_id = $2 WHERE id = $1`,
      [a, waiverId],
    );
    const signOff = (state: 'done' | 'waived') =>
      exec(
        scope,
        `INSERT INTO app.project_closure_checklists
           (tenant_id, organization_id, project_id, item, state, waiver_approval_request_id, completed_at)
         VALUES ($1, $2, $3, 'uat_signed_off', $4, $5, now())`,
        [
          scope.tenantId,
          scope.organizationId,
          projectId,
          state,
          state === 'waived' ? requestId : null,
        ],
      );
    const blocked = CHECK('project_closure_checklists_uat_blocker_check');
    // B is still open: the approved waiver of A alone signs off nothing.
    await expect(signOff('waived')).rejects.toMatchObject(blocked);
    await expect(signOff('done')).rejects.toMatchObject(blocked);
    // B fixed, the item is waived; B then reopens before the completion.
    const setB = (status: string) =>
      exec(scope, 'UPDATE app.uat_observations SET status = $2 WHERE id = $1', [b, status]);
    await setB('fixed');
    await signOff('waived');
    await setB('open');
    const complete = () =>
      exec(
        scope,
        `UPDATE app.projects SET status = 'completed', completed_at = now() WHERE id = $1`,
        [projectId],
      );
    await expect(complete()).rejects.toMatchObject(CHECK('projects_uat_blocker_check'));
    // An open critical observation of another session of the project blocks too.
    await setB('fixed');
    const other = await observation(await session(projectId));
    await expect(complete()).rejects.toMatchObject(CHECK('projects_uat_blocker_check'));
    await exec(scope, `UPDATE app.uat_observations SET status = 'closed' WHERE id = $1`, [other]);
    await complete();
    // Completed: no blocker can be raised or reopened in it.
    const after = CHECK('uat_observations_completed_check');
    await expect(setB('open')).rejects.toMatchObject(after);
    await expect(observation(sessionId)).rejects.toMatchObject(after);
  });

  it('keeps a session in its project and an observation in its session (W3)', async () => {
    const { scope, sessionId, session, observation } = await setup();
    const other = await newProject(scope);
    const otherSession = await session(other.projectId);
    const observationId = await observation(sessionId);
    await expect(
      exec(scope, 'UPDATE app.uat_sessions SET project_id = $2 WHERE id = $1', [
        sessionId,
        other.projectId,
      ]),
    ).rejects.toMatchObject(CHECK('uat_sessions_project_immutable_check'));
    await expect(
      exec(scope, 'UPDATE app.uat_observations SET uat_session_id = $2 WHERE id = $1', [
        observationId,
        otherSession,
      ]),
    ).rejects.toMatchObject(CHECK('uat_observations_session_immutable_check'));
  });

  for (const first of ['completion', 'reopen'] as const) {
    it(`serialises a reopened blocker and a concurrent completion on the project row, ${first} first (W3)`, async () => {
      const { scope, sessionId, projectId, observation } = await setup();
      await activeProjectReadyToClose(scope, projectId);
      const b = await observation(sessionId);
      await exec(scope, `UPDATE app.uat_observations SET status = 'fixed' WHERE id = $1`, [b]);
      await exec(
        scope,
        `INSERT INTO app.project_closure_checklists
           (tenant_id, organization_id, project_id, item, state, completed_at)
         VALUES ($1, $2, $3, 'uat_signed_off', 'done', now())`,
        [scope.tenantId, scope.organizationId, projectId],
      );
      const complete = [
        `UPDATE app.projects SET status = 'completed', completed_at = now() WHERE id = $1`,
        [projectId],
      ] as const;
      const reopen = [
        `UPDATE app.uat_observations SET status = 'open' WHERE id = $1`,
        [b],
      ] as const;
      const [held, raced] = first === 'completion' ? [complete, reopen] : [reopen, complete];
      const holder = await openTx(scope);
      const waiter = await openTx(scope);
      try {
        await holder.c.query(held[0], [...held[1]]);
        // The waiter waits for the holder (on the project row; before W3 only on the tenant audit lock, after which it
        // went through), then fails.
        const outcome = await racedAfterCommit(holder.c, waiter, raced[0], [...raced[1]]);
        expect(outcome).toMatchObject(
          CHECK(
            first === 'completion'
              ? 'uat_observations_completed_check'
              : 'projects_uat_blocker_check',
          ),
        );
      } finally {
        holder.c.release(true);
        waiter.c.release(true);
      }
      const { rows } = await admin.query<{ status: string; observation: string }>(
        `SELECT p.status, o.status AS observation FROM app.projects p, app.uat_observations o
          WHERE p.id = $1 AND o.id = $2`,
        [projectId, b],
      );
      expect(rows).toEqual([
        first === 'completion'
          ? { status: 'completed', observation: 'fixed' }
          : { status: 'uat', observation: 'open' },
      ]);
    });
  }

  /** How a query ended: 'done', or its error. */
  const settled = (pending: Promise<unknown>) =>
    pending.then(
      () => 'done',
      (error: unknown) => error,
    );

  it('closes a project in one transaction while a blocker reopens, without a deadlock (X1)', async () => {
    const { scope, sessionId, projectId, observation } = await setup();
    await activeProjectReadyToClose(scope, projectId);
    const b = await observation(sessionId);
    await exec(scope, `UPDATE app.uat_observations SET status = 'fixed' WHERE id = $1`, [b]);
    const closer = await openTx(scope);
    const reopener = await openTx(scope);
    try {
      for (const t of [closer, reopener]) await t.c.query(`SET LOCAL lock_timeout = '5s'`);
      // The closer marks the last item (locking the project, then its tenant's audit lock) ...
      await closer.c.query(
        `INSERT INTO app.project_closure_checklists
           (tenant_id, organization_id, project_id, item, state, completed_at)
         VALUES ($1, $2, $3, 'uat_signed_off', 'done', now())`,
        [scope.tenantId, scope.organizationId, projectId],
      );
      // ... the reopen waits (for the project row; under FOR SHARE it got a share lock and waited on the audit lock)
      const reopened = settled(
        reopener.c.query(`UPDATE app.uat_observations SET status = 'open' WHERE id = $1`, [b]),
      );
      await untilWaiting(reopener.pid, reopened);
      // ... and the closer completes the project: under FOR SHARE that waited on the reopen's share lock (40P01).
      const completed = settled(
        closer.c
          .query(
            `UPDATE app.projects SET status = 'completed', completed_at = now() WHERE id = $1`,
            [projectId],
          )
          .then(() => closer.c.query('COMMIT')),
      );
      expect(await completed).toBe('done');
      expect(await reopened).toMatchObject(CHECK('uat_observations_completed_check'));
    } finally {
      closer.c.release(true);
      reopener.c.release(true);
    }
    const { rows } = await admin.query<{ status: string; observation: string }>(
      `SELECT p.status, o.status AS observation FROM app.projects p, app.uat_observations o
        WHERE p.id = $1 AND o.id = $2`,
      [projectId, b],
    );
    expect(rows).toEqual([{ status: 'completed', observation: 'fixed' }]);
  });

  it('closes a project in one transaction while another checklist item changes, without a deadlock (X1)', async () => {
    const { scope, projectId } = await setup();
    await activeProjectReadyToClose(scope, projectId);
    const closer = await openTx(scope);
    const editor = await openTx(scope);
    try {
      for (const t of [closer, editor]) await t.c.query(`SET LOCAL lock_timeout = '5s'`);
      await closer.c.query(
        `INSERT INTO app.project_closure_checklists
           (tenant_id, organization_id, project_id, item, state, completed_at)
         VALUES ($1, $2, $3, 'uat_signed_off', 'done', now())`,
        [scope.tenantId, scope.organizationId, projectId],
      );
      const edited = settled(
        editor.c.query(
          `UPDATE app.project_closure_checklists SET note = 'Signed off by finance'
            WHERE project_id = $1 AND item = 'billing_complete'`,
          [projectId],
        ),
      );
      await untilWaiting(editor.pid, edited);
      const completed = settled(
        closer.c
          .query(
            `UPDATE app.projects SET status = 'completed', completed_at = now() WHERE id = $1`,
            [projectId],
          )
          .then(() => closer.c.query('COMMIT')),
      );
      expect(await completed).toBe('done');
      expect(await edited).toMatchObject(CHECK('project_closure_checklists_completed_check'));
    } finally {
      closer.c.release(true);
      editor.c.release(true);
    }
    const { rows } = await admin.query<{ status: string; note: string | null }>(
      `SELECT p.status, c.note FROM app.projects p JOIN app.project_closure_checklists c ON c.project_id = p.id
        WHERE p.id = $1 AND c.item = 'billing_complete'`,
      [projectId],
    );
    expect(rows).toEqual([{ status: 'completed', note: null }]);
  });

  it('raises a blocker and edits the project in one transaction while another blocker reopens, without a deadlock (X1)', async () => {
    const { scope, sessionId, projectId, observation } = await setup();
    await activeProjectReadyToClose(scope, projectId);
    const b = await observation(sessionId);
    await exec(scope, `UPDATE app.uat_observations SET status = 'fixed' WHERE id = $1`, [b]);
    const raiser = await openTx(scope);
    const reopener = await openTx(scope);
    try {
      for (const t of [raiser, reopener]) await t.c.query(`SET LOCAL lock_timeout = '5s'`);
      await raiser.c.query(
        `INSERT INTO app.uat_observations (tenant_id, organization_id, uat_session_id, severity, description)
         VALUES ($1, $2, $3, 'critical', 'Totals still wrong')`,
        [scope.tenantId, scope.organizationId, sessionId],
      );
      const reopened = settled(
        reopener.c.query(`UPDATE app.uat_observations SET status = 'open' WHERE id = $1`, [b]),
      );
      await untilWaiting(reopener.pid, reopened);
      const held = settled(
        raiser.c
          .query(`UPDATE app.projects SET name = 'Website rebuild, phase 2' WHERE id = $1`, [
            projectId,
          ])
          .then(() => raiser.c.query('COMMIT')),
      );
      expect(await held).toBe('done');
      expect(await reopened).toBe('done');
      await reopener.c.query('COMMIT');
    } finally {
      raiser.c.release(true);
      reopener.c.release(true);
    }
    const { rows } = await admin.query<{ name: string; observation: string }>(
      `SELECT p.name, o.status AS observation FROM app.projects p, app.uat_observations o
        WHERE p.id = $1 AND o.id = $2`,
      [projectId, b],
    );
    expect(rows).toEqual([{ name: 'Website rebuild, phase 2', observation: 'open' }]);
  });

  it('keeps a closure item the item it was created as, so a done item cannot become the UAT sign-off (X2)', async () => {
    const { scope, sessionId, projectId, observation } = await setup();
    await activeProjectReadyToClose(scope, projectId);
    await observation(sessionId);
    await expect(
      exec(
        scope,
        `UPDATE app.project_closure_checklists SET item = 'uat_signed_off'
          WHERE project_id = $1 AND item = 'deliverables_accepted'`,
        [projectId],
      ),
    ).rejects.toMatchObject(CHECK('project_closure_checklists_item_immutable_check'));
    const { rows } = await admin.query<{ item: string }>(
      `SELECT item FROM app.project_closure_checklists WHERE project_id = $1 ORDER BY item`,
      [projectId],
    );
    expect(rows.map((r) => r.item)).not.toContain('uat_signed_off');
  });

  it('refuses a blocker whose session its guard cannot find, as when one statement writes the session after it (X3)', async () => {
    const { scope, sessionId, projectId, observation } = await setup();
    await activeProjectReadyToClose(scope, projectId);
    const b = await observation(sessionId);
    await exec(scope, `UPDATE app.uat_observations SET status = 'closed' WHERE id = $1`, [b]);
    await exec(
      scope,
      `INSERT INTO app.project_closure_checklists
         (tenant_id, organization_id, project_id, item, state, completed_at)
       VALUES ($1, $2, $3, 'uat_signed_off', 'done', now())`,
      [scope.tenantId, scope.organizationId, projectId],
    );
    await exec(
      scope,
      `UPDATE app.projects SET status = 'completed', completed_at = now() WHERE id = $1`,
      [projectId],
    );
    const lateSession = randomUUID();
    // The unreferenced WITH runs after the main INSERT, so the observation's guard runs before its session exists;
    // the FK is checked only at the end of the statement, when it does. Unchecked, this put an open critical
    // observation into a completed project.
    await expect(
      exec(
        scope,
        `WITH s AS (
           INSERT INTO app.uat_sessions (id, tenant_id, organization_id, project_id, title)
           VALUES ($3, $1, $2, $4, 'Late session'))
         INSERT INTO app.uat_observations (tenant_id, organization_id, uat_session_id, severity, description)
         VALUES ($1, $2, $3, 'critical', 'Raised after completion')`,
        [scope.tenantId, scope.organizationId, lateSession, projectId],
      ),
    ).rejects.toMatchObject(CHECK('uat_observations_session_missing_check'));
    const { rows } = await admin.query('SELECT 1 FROM app.uat_sessions WHERE id = $1', [
      lateSession,
    ]);
    expect(rows).toEqual([]);
  });
});

describe('budgets (carry-forward 7 and 8)', () => {
  it('ties the NPR total to the rate: NPR is its own equivalent, a foreign total is rounded at the rate', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    await expect(
      insertBudget(scope, projectId, {
        currency: 'NPR',
        fx: '1.5',
        total: '100.00',
        totalNpr: '150.00',
        lines: [['100.00', '150.00']],
      }),
    ).rejects.toMatchObject(CHECK('project_budgets_npr_check'));
    await expect(
      insertBudget(scope, projectId, {
        currency: 'USD',
        fx: '0',
        total: '0.00',
        totalNpr: '0.00',
        lines: [],
      }),
    ).rejects.toMatchObject(CHECK('project_budgets_fx_rate_check'));
    await expect(
      insertBudget(scope, projectId, {
        currency: 'USD',
        fx: '133.456789',
        total: '1000.00',
        totalNpr: '133456.00',
        lines: [['1000.00', '133456.00']],
      }),
    ).rejects.toMatchObject(CHECK('project_budgets_npr_check'));
    await expect(
      insertBudget(scope, projectId, {
        currency: 'USD',
        fx: '133.456789',
        total: '-1.00',
        totalNpr: '-133.46',
        lines: [],
      }),
    ).rejects.toMatchObject(CHECK('project_budgets_amounts_check'));
    // round(1000.03 * 133.456789, 2) = 133460.79, spread over the lines within a paisa each.
    await expect(
      insertBudget(scope, projectId, {
        currency: 'USD',
        fx: '133.456789',
        total: '1000.03',
        totalNpr: '133460.79',
        lines: [
          ['500.01', '66729.73'],
          ['500.02', '66731.06'],
        ],
      }),
    ).resolves.toMatch(/[0-9a-f-]{36}/);
  });

  it('refuses, at commit, lines that do not sum to the totals or are not at the rate', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    await expect(
      insertBudget(scope, projectId, {
        currency: 'NPR',
        fx: '1',
        total: '1000.00',
        totalNpr: '1000.00',
        lines: [['600.00', '600.00']],
      }),
    ).rejects.toMatchObject(CHECK('project_budget_lines_sum_check'));
    await expect(
      insertBudget(scope, projectId, {
        currency: 'NPR',
        fx: '1',
        total: '1000.00',
        totalNpr: '1000.00',
        lines: [
          ['600.00', '600.05'],
          ['400.00', '399.95'],
        ],
      }),
    ).rejects.toMatchObject(CHECK('project_budget_lines_npr_check'));
  });

  it('never changes or deletes an approved budget or its lines, and supersedes it only by a later revision', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const baseline = await insertBudget(scope, projectId, {
      currency: 'NPR',
      fx: '1',
      total: '1000.00',
      totalNpr: '1000.00',
      lines: [['1000.00', '1000.00']],
    });
    await approve(scope, baseline);
    const immutable = CHECK('project_budgets_immutable_check');
    const linesImmutable = CHECK('project_budget_lines_immutable_check');

    await expect(
      exec(scope, `UPDATE app.project_budgets SET reason = 'edited' WHERE id = $1`, [baseline]),
    ).rejects.toMatchObject(immutable);
    await expect(
      exec(
        scope,
        `UPDATE app.project_budgets SET status = 'draft', approved_at = NULL WHERE id = $1`,
        [baseline],
      ),
    ).rejects.toMatchObject(immutable);
    await expect(
      exec(scope, 'DELETE FROM app.project_budgets WHERE id = $1', [baseline]),
    ).rejects.toMatchObject(immutable);
    await expect(
      exec(scope, `UPDATE app.project_budget_lines SET description = 'x' WHERE budget_id = $1`, [
        baseline,
      ]),
    ).rejects.toMatchObject(linesImmutable);
    await expect(
      exec(scope, 'DELETE FROM app.project_budget_lines WHERE budget_id = $1', [baseline]),
    ).rejects.toMatchObject(linesImmutable);
    await expect(
      exec(
        scope,
        `INSERT INTO app.project_budget_lines
           (tenant_id, organization_id, budget_id, line_no, category, description, amount, npr_equiv)
         VALUES ($1, $2, $3, 2, 'other', 'More', 0, 0)`,
        [scope.tenantId, scope.organizationId, baseline],
      ),
    ).rejects.toMatchObject(linesImmutable);

    const revision = await insertBudget(scope, projectId, {
      kind: 'revision',
      revision: 1,
      currency: 'NPR',
      fx: '1',
      total: '1500.00',
      totalNpr: '1500.00',
      lines: [['1500.00', '1500.00']],
    });
    const supersede = (by: string, extra = '') =>
      exec(
        scope,
        `UPDATE app.project_budgets SET status = 'superseded', superseded_at = now(),
           superseded_by_budget_id = $2, version = version + 1 ${extra} WHERE id = $1`,
        [baseline, by],
      );
    // Supersession may not smuggle in another change.
    await expect(
      supersede(revision, `, total_amount = 0, total_npr_equiv = 0`),
    ).rejects.toMatchObject(immutable);
    // One approved version per project: the old one is superseded before the new one is approved.
    await expect(approve(scope, revision)).rejects.toMatchObject({
      code: '23505',
      constraint: 'project_budgets_one_approved_per_project',
    });
    // ...in the same transaction: a supersession whose replacement is still a draft at commit is refused.
    await expect(supersede(revision)).rejects.toMatchObject(
      CHECK('project_budgets_replacement_check'),
    );
    const revisionApproval = await budgetApproval(scope, revision);
    await inTx(scope, async (c) => {
      await c.query(
        `UPDATE app.project_budgets SET status = 'superseded', superseded_at = now(),
           superseded_by_budget_id = $2, version = version + 1 WHERE id = $1`,
        [baseline, revision],
      );
      await c.query(APPROVE_BUDGET, [revision, revisionApproval]);
    });
    await expect(
      exec(scope, `UPDATE app.project_budgets SET status = 'approved' WHERE id = $1`, [baseline]),
    ).rejects.toMatchObject(immutable);

    // A later revision cannot be superseded by an earlier one.
    const { rows } = await admin.query<{ status: string }>(
      'SELECT status FROM app.project_budgets WHERE id = ANY($1) ORDER BY revision_no',
      [[baseline, revision]],
    );
    expect(rows.map((r) => r.status)).toEqual(['superseded', 'approved']);
    await expect(
      exec(
        scope,
        `UPDATE app.project_budgets SET status = 'superseded', superseded_at = now(),
           superseded_by_budget_id = $2 WHERE id = $1`,
        [revision, baseline],
      ),
    ).rejects.toMatchObject(CHECK('project_budgets_supersede_check'));
  });

  it('creates every version as a draft, and supersedes only an approved one', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    await expect(
      exec(
        scope,
        `INSERT INTO app.project_budgets (tenant_id, organization_id, project_id, kind, revision_no, status,
           currency, fx_rate, submitted_at, approved_at)
         VALUES ($1, $2, $3, 'baseline', 0, 'approved', 'NPR', 1, now(), now())`,
        [scope.tenantId, scope.organizationId, projectId],
      ),
    ).rejects.toMatchObject(CHECK('project_budgets_immutable_check'));
    const baseline = await insertBudget(scope, projectId, NPR_1000);
    const revision = await insertBudget(scope, projectId, {
      ...NPR_1000,
      kind: 'revision',
      revision: 1,
    });
    // A draft is never superseded, even naming a later revision (it would pass as replaced without an approval).
    await expect(
      exec(
        scope,
        `UPDATE app.project_budgets SET status = 'superseded', submitted_at = now(), approved_at = now(),
           superseded_at = now(), superseded_by_budget_id = $2 WHERE id = $1`,
        [baseline, revision],
      ),
    ).rejects.toMatchObject(CHECK('project_budgets_supersede_check'));
  });

  it('refuses a line edit that waited for a concurrent approval of its budget (R2)', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const budgetId = await insertBudget(scope, projectId, NPR_1000);
    const requestId = await budgetApproval(scope, budgetId);
    const approver = await openTx(scope);
    const editor = await openTx(scope);
    try {
      await approver.c.query(APPROVE_BUDGET, [budgetId, requestId]);
      // A change of no amount: the totals check at commit cannot catch it, only the lock can.
      const outcome = await racedAfterCommit(
        approver.c,
        editor,
        `UPDATE app.project_budget_lines SET category = 'other', description = 'After approval'
          WHERE budget_id = $1`,
        [budgetId],
      );
      expect(outcome).toMatchObject(CHECK('project_budget_lines_immutable_check'));
    } finally {
      // Destroyed, not returned to the pool: either may still be inside its transaction.
      approver.c.release(true);
      editor.c.release(true);
    }
    const { rows } = await admin.query<{ category: string; status: string }>(
      `SELECT l.category, b.status FROM app.project_budget_lines l
         JOIN app.project_budgets b ON b.id = l.budget_id WHERE l.budget_id = $1`,
      [budgetId],
    );
    expect(rows).toEqual([{ category: 'labour', status: 'approved' }]);
  });

  it('refuses a line whose budget its guard cannot find, as when one statement writes the budget after it (X3)', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const budgetId = randomUUID();
    // The unreferenced WITH runs after the main INSERT, so the line's guard runs before its budget exists; the FK is
    // checked only at the end of the statement, when it does.
    await expect(
      exec(
        scope,
        `WITH b AS (
           INSERT INTO app.project_budgets
             (id, tenant_id, organization_id, project_id, kind, revision_no, currency, fx_rate, total_amount,
              total_npr_equiv)
           VALUES ($3, $1, $2, $4, 'baseline', 0, 'NPR', 1, 1000, 1000))
         INSERT INTO app.project_budget_lines
           (tenant_id, organization_id, budget_id, line_no, category, description, amount, npr_equiv)
         VALUES ($1, $2, $3, 1, 'labour', 'Engineering', 1000, 1000)`,
        [scope.tenantId, scope.organizationId, budgetId, projectId],
      ),
    ).rejects.toMatchObject(CHECK('project_budget_lines_budget_missing_check'));
    const { rows } = await admin.query('SELECT 1 FROM app.project_budgets WHERE id = $1', [
      budgetId,
    ]);
    expect(rows).toEqual([]);
  });

  it('approves a version only on its own approved project_budget request, of its NPR total, which then never changes (S1)', async () => {
    const scope = await newScope();
    const { projectId, pmUserId } = await newProject(scope);
    const budgetId = await insertBudget(scope, projectId, NPR_1000);
    const otherBudget = await insertBudget(scope, (await newProject(scope)).projectId, NPR_1000);
    const approveWith = (requestId: string) => exec(scope, APPROVE_BUDGET, [budgetId, requestId]);
    const request = (
      documentType: string,
      documentId: string,
      status: 'pending' | 'approved' | 'rejected',
      facts: Record<string, unknown> = {},
    ) => insertApprovalRequest(scope, documentType, documentId, status, pmUserId, facts);

    // No evidence at all: before S1 this approved the baseline, and activation trusted it.
    await expect(
      exec(
        scope,
        `UPDATE app.project_budgets SET status = 'approved', submitted_at = now(), approved_at = now() WHERE id = $1`,
        [budgetId],
      ),
    ).rejects.toMatchObject(CHECK('project_budgets_approval_request_check'));
    const refused = CHECK('project_budgets_approval_check');
    for (const requestId of [
      await request('project_budget', budgetId, 'pending'),
      await request('project_budget', budgetId, 'rejected'),
      await request('uat_waiver', budgetId, 'approved'),
      await request('project_budget', otherBudget, 'approved'),
    ]) {
      await expect(approveWith(requestId)).rejects.toMatchObject(refused);
    }
    const wrongAmount = CHECK('project_budgets_approval_amount_check');
    for (const amountNpr of ['999.99', 'a lot', null]) {
      await expect(
        approveWith(await request('project_budget', budgetId, 'approved', { amountNpr })),
        String(amountNpr),
      ).rejects.toMatchObject(wrongAmount);
    }
    const requestId = await request('project_budget', budgetId, 'approved', {
      amountNpr: '1000.00',
      budgetKind: 'baseline',
    });
    await approveWith(requestId);

    // The evidence stays: the request never leaves approved, changes its document or its facts, nor goes away.
    const immutable = CHECK('approval_requests_project_budget_immutable_check');
    for (const sql of [
      `UPDATE app.approval_requests SET status = 'cancelled' WHERE id = $1`,
      `UPDATE app.approval_requests SET document_id = gen_random_uuid() WHERE id = $1`,
      `UPDATE app.approval_requests SET facts = '{"amountNpr": "5.00"}'::jsonb WHERE id = $1`,
      'DELETE FROM app.approval_requests WHERE id = $1',
    ]) {
      await expect(exec(scope, sql, [requestId]), sql).rejects.toMatchObject(immutable);
    }
    // ...and the approved version keeps naming it.
    await expect(
      exec(scope, 'UPDATE app.project_budgets SET approval_request_id = $2 WHERE id = $1', [
        budgetId,
        await request('project_budget', budgetId, 'approved'),
      ]),
    ).rejects.toMatchObject(CHECK('project_budgets_immutable_check'));
  });

  it('never renumbers a version, so a supersession cannot be made to point at an earlier one (S5)', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope);
    const revision = (no: number) =>
      insertBudget(scope, projectId, { ...NPR_1000, kind: 'revision', revision: no });
    const third = await revision(3);
    await approve(scope, third);
    const fifth = await revision(5);
    const fifthApproval = await budgetApproval(scope, fifth);
    const renumbered = CHECK('project_budgets_revision_immutable_check');

    // Supersede 3 by 5 (later, so allowed), then renumber 5 to 2 and approve it, all in one transaction: before S5
    // this committed, leaving revision 3 superseded by an earlier revision.
    await expect(
      inTx(scope, async (c) => {
        await c.query(
          `UPDATE app.project_budgets SET status = 'superseded', superseded_at = now(),
             superseded_by_budget_id = $2, version = version + 1 WHERE id = $1`,
          [third, fifth],
        );
        await c.query('UPDATE app.project_budgets SET revision_no = 2 WHERE id = $1', [fifth]);
        await c.query(APPROVE_BUDGET, [fifth, fifthApproval]);
      }),
    ).rejects.toMatchObject(renumbered);
    // A draft keeps its number too, and its kind.
    await expect(
      exec(scope, 'UPDATE app.project_budgets SET revision_no = 6 WHERE id = $1', [fifth]),
    ).rejects.toMatchObject(renumbered);
    await expect(
      exec(
        scope,
        `UPDATE app.project_budgets SET kind = 'baseline', revision_no = 0, reason = NULL WHERE id = $1`,
        [fifth],
      ),
    ).rejects.toMatchObject(renumbered);
    const { rows } = await admin.query<{ revision_no: number; status: string }>(
      'SELECT revision_no, status FROM app.project_budgets WHERE id = ANY($1) ORDER BY revision_no',
      [[third, fifth]],
    );
    expect(rows).toEqual([
      { revision_no: 3, status: 'approved' },
      { revision_no: 5, status: 'draft' },
    ]);
  });
});

describe('timesheets and cost rates (D-P5-03, D-P5-07, carry-forward 7)', () => {
  async function setup() {
    const scope = await newScope();
    const { projectId, pmUserId } = await newProject(scope);
    const userId = await staffUser(scope);
    const rateId = await exec(
      scope,
      `INSERT INTO app.employee_cost_rates (tenant_id, organization_id, user_id, effective_from, hourly_rate)
       VALUES ($1, $2, $3, '2026-01-01', 500) RETURNING id`,
      [scope.tenantId, scope.organizationId, userId],
    );
    return { scope, projectId, pmUserId, userId, rateId };
  }

  const INSERT_ENTRY = `INSERT INTO app.timesheet_entries
      (tenant_id, organization_id, user_id, project_id, work_date, unit, quantity, workday_hours, hours, billable,
       description)
    VALUES ($1, $2, $3, $4, '2026-11-30', $5, $6, $7, $8, true, 'Build') RETURNING id`;

  it('converts days with the workday hours it stores (8.00 by default, so a half day is 4.00)', async () => {
    const { scope, projectId, userId } = await setup();
    const entry = (unit: string, quantity: string, workday: string, hours: string) =>
      exec(scope, INSERT_ENTRY, [
        scope.tenantId,
        scope.organizationId,
        userId,
        projectId,
        unit,
        quantity,
        workday,
        hours,
      ]);
    await expect(entry('half_day', '1', '8.00', '4.00')).resolves.toMatch(/[0-9a-f-]{36}/);
    await expect(entry('full_day', '1', '7.50', '7.50')).resolves.toMatch(/[0-9a-f-]{36}/);
    await expect(entry('hours', '2.25', '8.00', '2.25')).resolves.toMatch(/[0-9a-f-]{36}/);
    await expect(entry('half_day', '1', '8.00', '5.00')).rejects.toMatchObject(
      CHECK('timesheet_entries_hours_check'),
    );
    // An odd-hundredth workday halves half up, as entryHours in @bos/contracts computes it: 8.03 -> 4.02, 7.05 -> 3.53.
    await expect(entry('half_day', '1', '8.03', '4.02')).resolves.toMatch(/[0-9a-f-]{36}/);
    await expect(entry('half_day', '1', '7.05', '3.53')).resolves.toMatch(/[0-9a-f-]{36}/);
    for (const [workday, hours] of [
      ['8.03', '4.01'],
      ['7.05', '3.52'],
    ] as const) {
      await expect(entry('half_day', '1', workday, hours)).rejects.toMatchObject(
        CHECK('timesheet_entries_hours_check'),
      );
    }
    await expect(entry('full_day', '2', '8.00', '8.00')).rejects.toMatchObject(
      CHECK('timesheet_entries_quantity_check'),
    );
    const settingsId = await exec(
      scope,
      'INSERT INTO app.project_settings (tenant_id, organization_id) VALUES ($1, $2) RETURNING id',
      [scope.tenantId, scope.organizationId],
    );
    const { rows } = await admin.query<{ workday_hours: string }>(
      'SELECT workday_hours FROM app.project_settings WHERE id = $1',
      [settingsId],
    );
    expect(rows[0]?.workday_hours).toBe('8.00');
    await expect(
      exec(scope, 'UPDATE app.project_settings SET workday_hours = 25 WHERE id = $1', [settingsId]),
    ).rejects.toMatchObject(CHECK('project_settings_workday_hours_check'));
  });

  const SUBMIT = `UPDATE app.timesheet_entries SET status = 'submitted', submitted_at = now() WHERE id = $1`;
  const LINE_MANAGER_APPROVE = `UPDATE app.timesheet_entries SET status = 'line_manager_approved',
      line_manager_approved_at = now(), line_manager_approved_by = $2 WHERE id = $1`;
  const APPROVE_ENTRY = `UPDATE app.timesheet_entries SET status = 'approved', approved_at = now(), approved_by = $2,
      cost_rate_id = $3, frozen_cost_rate = $4, cost_currency = 'NPR', computed_cost = $5 WHERE id = $1`;

  /** A half-day entry (4.00 hours on 2026-11-30) of `userId`, submitted and approved by the line manager. */
  async function atFinalStage(
    scope: Scope,
    projectId: string,
    userId: string,
    lineManager: string,
  ) {
    const entryId = await exec(scope, INSERT_ENTRY, [
      scope.tenantId,
      scope.organizationId,
      userId,
      projectId,
      'half_day',
      '1',
      '8.00',
      '4.00',
    ]);
    await exec(scope, SUBMIT, [entryId]);
    await exec(scope, LINE_MANAGER_APPROVE, [entryId, lineManager]);
    return entryId;
  }

  it('freezes the rate and cost on approval, and then never changes or deletes the entry', async () => {
    const { scope, projectId, pmUserId, userId, rateId } = await setup();
    const lineManager = await staffUser(scope);
    const entryId = await atFinalStage(scope, projectId, userId, lineManager);
    const approveWith = (computed: string) =>
      exec(scope, APPROVE_ENTRY, [entryId, pmUserId, rateId, '500', computed]);
    await expect(approveWith('1999.99')).rejects.toMatchObject(
      CHECK('timesheet_entries_cost_frozen_check'),
    );
    await approveWith('2000.00');

    const immutable = CHECK('timesheet_entries_immutable_check');
    await expect(
      exec(scope, `UPDATE app.timesheet_entries SET description = 'edited' WHERE id = $1`, [
        entryId,
      ]),
    ).rejects.toMatchObject(immutable);
    await expect(
      exec(
        scope,
        `UPDATE app.timesheet_entries SET status = 'returned', decision_reason = 'x' WHERE id = $1`,
        [entryId],
      ),
    ).rejects.toMatchObject(immutable);
    await expect(
      exec(scope, 'DELETE FROM app.timesheet_entries WHERE id = $1', [entryId]),
    ).rejects.toMatchObject(immutable);
  });

  it("refuses a frozen rate from another person's rate card", async () => {
    const { scope, projectId, pmUserId, userId, rateId } = await setup();
    const lineManager = await staffUser(scope);
    const entryId = await atFinalStage(scope, projectId, pmUserId, lineManager);
    await expect(
      exec(scope, APPROVE_ENTRY, [entryId, userId, rateId, '500', '2000.00']),
    ).rejects.toMatchObject(CHECK('timesheet_entries_cost_rate_check'));
  });

  it('moves only draft -> submitted -> line manager -> approved, and locks a submitted entry (D-P5-11)', async () => {
    const { scope, projectId, pmUserId, userId, rateId } = await setup();
    const lineManager = await staffUser(scope);
    const transition = CHECK('timesheet_entries_transition_check');
    const locked = CHECK('timesheet_entries_locked_check');
    const params = [
      scope.tenantId,
      scope.organizationId,
      userId,
      projectId,
      'hours',
      '2',
      '8.00',
      '2',
    ];
    await expect(
      exec(
        scope,
        `INSERT INTO app.timesheet_entries
           (tenant_id, organization_id, user_id, project_id, work_date, unit, quantity, workday_hours, hours,
            billable, description, status, submitted_at, line_manager_approved_at, line_manager_approved_by,
            approved_at, approved_by, cost_rate_id, frozen_cost_rate, cost_currency, computed_cost)
         VALUES ($1, $2, $3, $4, '2026-11-30', $5, $6, $7, $8, true, 'Build', 'approved', now(), now(), $9, now(),
                 $9, $10, 500, 'NPR', 1000)`,
        [...params, pmUserId, rateId],
      ),
    ).rejects.toMatchObject(transition);

    const entryId = await exec(scope, INSERT_ENTRY, params);
    const approveFinal = () =>
      exec(scope, APPROVE_ENTRY, [entryId, pmUserId, rateId, '500', '1000.00']);
    await expect(approveFinal()).rejects.toMatchObject(transition);
    await exec(scope, SUBMIT, [entryId]);
    // The line manager's stage cannot be skipped.
    await expect(approveFinal()).rejects.toMatchObject(transition);
    // Submitted content is locked, and the entry is not deleted.
    await expect(
      exec(scope, `UPDATE app.timesheet_entries SET description = 'Edited' WHERE id = $1`, [
        entryId,
      ]),
    ).rejects.toMatchObject(locked);
    await expect(
      exec(scope, `UPDATE app.timesheet_entries SET quantity = 3, hours = 3 WHERE id = $1`, [
        entryId,
      ]),
    ).rejects.toMatchObject(locked);
    await expect(
      exec(scope, 'DELETE FROM app.timesheet_entries WHERE id = $1', [entryId]),
    ).rejects.toMatchObject(locked);
    // Each stage records who decided.
    await expect(
      exec(
        scope,
        `UPDATE app.timesheet_entries SET status = 'line_manager_approved' WHERE id = $1`,
        [entryId],
      ),
    ).rejects.toMatchObject(CHECK('timesheet_entries_line_manager_check'));
    await exec(scope, LINE_MANAGER_APPROVE, [entryId, lineManager]);
    await expect(
      exec(scope, `UPDATE app.timesheet_entries SET line_manager_approved_by = $2 WHERE id = $1`, [
        entryId,
        pmUserId,
      ]),
    ).rejects.toMatchObject(locked);
    await expect(
      exec(
        scope,
        `UPDATE app.timesheet_entries SET status = 'approved', approved_at = now(), approved_by = $2 WHERE id = $1`,
        [entryId, pmUserId],
      ),
    ).rejects.toMatchObject(CHECK('timesheet_entries_cost_rate_check'));
    await expect(
      exec(
        scope,
        `UPDATE app.timesheet_entries SET status = 'approved', approved_at = now(), cost_rate_id = $2,
           frozen_cost_rate = 500, cost_currency = 'NPR', computed_cost = 1000 WHERE id = $1`,
        [entryId, rateId],
      ),
    ).rejects.toMatchObject(CHECK('timesheet_entries_approved_check'));
    await approveFinal();

    // A return sends it back for edits, and a resubmission clears the line manager's earlier decision.
    const second = await exec(scope, INSERT_ENTRY, params);
    await exec(scope, SUBMIT, [second]);
    await exec(scope, LINE_MANAGER_APPROVE, [second, lineManager]);
    await exec(
      scope,
      `UPDATE app.timesheet_entries SET status = 'returned', decision_reason = 'Wrong project' WHERE id = $1`,
      [second],
    );
    await exec(scope, `UPDATE app.timesheet_entries SET description = 'Fixed' WHERE id = $1`, [
      second,
    ]);
    await expect(exec(scope, SUBMIT, [second])).rejects.toMatchObject(
      CHECK('timesheet_entries_line_manager_check'),
    );
    await exec(
      scope,
      `UPDATE app.timesheet_entries SET status = 'submitted', submitted_at = now(),
         line_manager_approved_at = NULL, line_manager_approved_by = NULL WHERE id = $1`,
      [second],
    );
  });

  it("keeps the line manager's decision through the final approval, with two approvers who are not the employee (S4, D-P5-11)", async () => {
    const { scope, projectId, pmUserId, userId, rateId } = await setup();
    const lineManager = await staffUser(scope);
    const decision = CHECK('timesheet_entries_decision_check');
    const approvers = CHECK('timesheet_entries_approvers_check');
    const entryId = await atFinalStage(scope, projectId, userId, lineManager);
    const finalWith = (approver: string, extra = '') =>
      exec(
        scope,
        `UPDATE app.timesheet_entries SET status = 'approved', approved_at = now(), approved_by = $2,
           cost_rate_id = $3, frozen_cost_rate = 500, cost_currency = 'NPR', computed_cost = 2000 ${extra}
         WHERE id = $1`,
        [entryId, approver, rateId],
      );
    // The final step may not rewrite who approved the first stage, or when (before S4 both passed).
    await expect(finalWith(pmUserId, ', line_manager_approved_by = $2')).rejects.toMatchObject(
      decision,
    );
    await expect(finalWith(pmUserId, ', line_manager_approved_at = now()')).rejects.toMatchObject(
      decision,
    );
    // Nor reject while rewriting it.
    await expect(
      exec(
        scope,
        `UPDATE app.timesheet_entries SET status = 'rejected', decision_reason = 'No', line_manager_approved_by = $2
          WHERE id = $1`,
        [entryId, pmUserId],
      ),
    ).rejects.toMatchObject(decision);
    // Nobody approves their own entry, and the final approver is not the line manager again.
    await expect(finalWith(userId)).rejects.toMatchObject(approvers);
    await expect(finalWith(lineManager)).rejects.toMatchObject(approvers);
    await finalWith(pmUserId);
    const { rows } = await admin.query<{ by: string; at_kept: boolean }>(
      `SELECT line_manager_approved_by AS by, line_manager_approved_at < approved_at AS at_kept
         FROM app.timesheet_entries WHERE id = $1`,
      [entryId],
    );
    expect(rows).toEqual([{ by: lineManager, at_kept: true }]);

    // The line manager is not the employee either.
    const own = await exec(scope, INSERT_ENTRY, [
      scope.tenantId,
      scope.organizationId,
      userId,
      projectId,
      'half_day',
      '1',
      '8.00',
      '4.00',
    ]);
    await exec(scope, SUBMIT, [own]);
    await expect(exec(scope, LINE_MANAGER_APPROVE, [own, userId])).rejects.toMatchObject(approvers);
    // The first stage cannot write the final approver's record.
    await expect(
      exec(
        scope,
        `UPDATE app.timesheet_entries SET status = 'line_manager_approved', line_manager_approved_at = now(),
           line_manager_approved_by = $2, approved_at = now(), approved_by = $3 WHERE id = $1`,
        [own, lineManager, pmUserId],
      ),
    ).rejects.toMatchObject(decision);
    // A return from the second stage may clear the first stage's record (and only clear it).
    await exec(scope, LINE_MANAGER_APPROVE, [own, lineManager]);
    // ...and may not rewrite when the entry was submitted.
    await expect(
      exec(
        scope,
        `UPDATE app.timesheet_entries SET status = 'returned', decision_reason = 'Split it',
           submitted_at = now() WHERE id = $1`,
        [own],
      ),
    ).rejects.toMatchObject(decision);
    await expect(
      exec(
        scope,
        `UPDATE app.timesheet_entries SET status = 'returned', decision_reason = 'Split it',
           line_manager_approved_by = $2 WHERE id = $1`,
        [own, pmUserId],
      ),
    ).rejects.toMatchObject(decision);
    await exec(
      scope,
      `UPDATE app.timesheet_entries SET status = 'returned', decision_reason = 'Split it',
         line_manager_approved_at = NULL, line_manager_approved_by = NULL WHERE id = $1`,
      [own],
    );
  });

  it('freezes exactly the rate card row in force on the work date, at its rate and currency (D-P5-07)', async () => {
    const { scope, projectId, pmUserId, userId, rateId: january } = await setup();
    const rate = (from: string, hourly: string) =>
      exec(
        scope,
        `INSERT INTO app.employee_cost_rates (tenant_id, organization_id, user_id, effective_from, hourly_rate)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [scope.tenantId, scope.organizationId, userId, from, hourly],
      );
    const november = await rate('2026-11-01', '600');
    const december = await rate('2026-12-01', '700');
    const lineManager = await staffUser(scope);
    const entryId = await atFinalStage(scope, projectId, userId, lineManager);
    const approveWith = (rateId: string, frozen: string, computed: string) =>
      exec(scope, APPROVE_ENTRY, [entryId, pmUserId, rateId, frozen, computed]);
    const refused = CHECK('timesheet_entries_cost_rate_check');
    // The work date is 2026-11-30: January's row was replaced, December's not yet in force.
    await expect(approveWith(january, '500', '2000.00')).rejects.toMatchObject(refused);
    await expect(approveWith(december, '700', '2800.00')).rejects.toMatchObject(refused);
    // The right row at a rate other than its own.
    await expect(approveWith(november, '500', '2000.00')).rejects.toMatchObject(refused);
    await approveWith(november, '600', '2400.00');
  });

  it('keeps one rate per person and start date, never negative, never ending before it starts', async () => {
    const { scope, userId } = await setup();
    const rate = (from: string, hourly: string, to: string | null = null) =>
      exec(
        scope,
        `INSERT INTO app.employee_cost_rates (tenant_id, organization_id, user_id, effective_from, effective_to, hourly_rate)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [scope.tenantId, scope.organizationId, userId, from, to, hourly],
      );
    await expect(rate('2026-01-01', '600')).rejects.toMatchObject({
      code: '23505',
      constraint: 'employee_cost_rates_tenant_org_user_from_unique',
    });
    await expect(rate('2026-06-01', '0')).rejects.toMatchObject(
      CHECK('employee_cost_rates_rates_check'),
    );
    await expect(rate('2026-06-01', '600', '2026-05-01')).rejects.toMatchObject(
      CHECK('employee_cost_rates_dates_check'),
    );
  });
});

describe('change requests (D-P5-08, carry-forward 2)', () => {
  async function insertRequest(
    scope: Scope,
    projectId: string,
    requestedBy: string,
    p: {
      currency: string;
      amount: string;
      fx: string;
      npr: string;
      addendum: boolean;
      status?: string;
    },
  ): Promise<string> {
    return exec(
      scope,
      `INSERT INTO app.project_change_requests
         (tenant_id, organization_id, project_id, number, origin, title, description, reason, status, requested_by,
          pricing, currency, amount, fx_rate, npr_equivalent, requires_signed_addendum)
       VALUES ($1, $2, $3, $4, 'staff', 'Change', 'Change it', 'Customer asked', $5, $6, 'priced', $7, $8, $9, $10,
               $11) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        projectId,
        `CR-${randomUUID().slice(0, 8)}`,
        p.status ?? 'assessing',
        requestedBy,
        p.currency,
        p.amount,
        p.fx,
        p.npr,
        p.addendum,
      ],
    );
  }

  it('needs the signed addendum flag exactly when |NPR equivalent| > 100,000, a descope included', async () => {
    const scope = await newScope();
    const { projectId, pmUserId } = await newProject(scope);
    const flag = CHECK('project_change_requests_addendum_check');
    const npr = (amount: string, addendum: boolean) =>
      insertRequest(scope, projectId, pmUserId, {
        currency: 'NPR',
        amount,
        fx: '1',
        npr: amount,
        addendum,
      });
    await expect(npr('-150000.00', false)).rejects.toMatchObject(flag);
    await expect(npr('-150000.00', true)).resolves.toMatch(/[0-9a-f-]{36}/);
    await expect(npr('150000.00', false)).rejects.toMatchObject(flag);
    await expect(npr('100000.00', true)).rejects.toMatchObject(flag);
    await expect(npr('-100000.00', false)).resolves.toMatch(/[0-9a-f-]{36}/);
    await expect(npr('-100000.01', true)).resolves.toMatch(/[0-9a-f-]{36}/);
    // A foreign amount is judged on its NPR equivalent: USD 800 at 133.25 is NPR 106,600.00.
    await expect(
      insertRequest(scope, projectId, pmUserId, {
        currency: 'USD',
        amount: '-800.00',
        fx: '133.25',
        npr: '-106600.00',
        addendum: true,
      }),
    ).resolves.toMatch(/[0-9a-f-]{36}/);
  });

  it('keeps the NPR equivalent at the rate and of the same sign, and never zero', async () => {
    const scope = await newScope();
    const { projectId, pmUserId } = await newProject(scope);
    const request = (currency: string, amount: string, fx: string, npr: string) =>
      insertRequest(scope, projectId, pmUserId, { currency, amount, fx, npr, addendum: false });
    await expect(request('USD', '100.00', '133.25', '13325.01')).rejects.toMatchObject(
      CHECK('project_change_requests_npr_check'),
    );
    await expect(request('NPR', '500.00', '1.2', '600.00')).rejects.toMatchObject(
      CHECK('project_change_requests_npr_check'),
    );
    await expect(request('NPR', '0.00', '1', '0.00')).rejects.toMatchObject(
      CHECK('project_change_requests_amount_check'),
    );
  });

  it('requires the signed addendum document from submission on', async () => {
    const scope = await newScope();
    const { projectId, pmUserId } = await newProject(scope);
    await expect(
      insertRequest(scope, projectId, pmUserId, {
        currency: 'NPR',
        amount: '-250000.00',
        fx: '1',
        npr: '-250000.00',
        addendum: true,
        status: 'pending_internal_approval',
      }),
    ).rejects.toMatchObject(CHECK('project_change_requests_addendum_document_check'));
  });
});

describe('milestones (carry-forward 5)', () => {
  it('are not customer-visible unless set, and bill only a line of their own project order', async () => {
    const scope = await newScope();
    const { projectId } = await newProject(scope, true);
    const milestoneId = await exec(
      scope,
      `INSERT INTO app.project_milestones (tenant_id, organization_id, project_id, seq, title)
       VALUES ($1, $2, $3, 1, 'Design signed off') RETURNING id`,
      [scope.tenantId, scope.organizationId, projectId],
    );
    const { rows } = await admin.query<{ customer_visible: boolean; billing_status: string }>(
      'SELECT customer_visible, billing_status FROM app.project_milestones WHERE id = $1',
      [milestoneId],
    );
    expect(rows[0]).toEqual({ customer_visible: false, billing_status: 'not_billing' });

    const otherCustomer = await insertCustomer(scope);
    const otherOrder = await insertSalesOrder(scope, otherCustomer);
    await exec(
      scope,
      `INSERT INTO app.billing_schedule_lines
         (tenant_id, organization_id, sales_order_id, seq, label, "trigger", amount, amount_npr)
       VALUES ($1, $2, $3, 1, 'All', 'milestone', 1130, 1130)`,
      [scope.tenantId, scope.organizationId, otherOrder],
    );
    await expect(
      exec(
        scope,
        `INSERT INTO app.project_milestones (tenant_id, organization_id, project_id, seq, title, sales_order_id,
           sales_order_schedule_line_seq, billing_status) VALUES ($1, $2, $3, 2, 'Go live', $4, 1, 'pending')`,
        [scope.tenantId, scope.organizationId, projectId, otherOrder],
      ),
    ).rejects.toMatchObject(FK('project_milestones_project_sales_order_fk'));
  });
});

describe('project management work (0225)', () => {
  async function setup() {
    const scope = await newScope();
    const { projectId, pmUserId } = await newProject(scope);
    const stateId = await exec(
      scope,
      `INSERT INTO app.pm_states (tenant_id, organization_id, project_id, name, "group", color, is_default)
       VALUES ($1, $2, $3, 'Todo', 'unstarted', '#3A3A3A', true) RETURNING id`,
      [scope.tenantId, scope.organizationId, projectId],
    );
    const item = (sequence: number, sortOrder: number | string, parentId: string | null = null) =>
      exec(
        scope,
        `INSERT INTO app.pm_work_items
           (tenant_id, organization_id, project_id, sequence_id, name, state_id, sort_order, parent_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          projectId,
          sequence,
          `Task ${sequence}`,
          stateId,
          sortOrder,
          parentId,
        ],
      );
    return { scope, projectId, pmUserId, stateId, item };
  }

  it('orders by a fractional sort order (a midpoint drop) and refuses NaN, infinity and zero', async () => {
    const { scope, projectId, item } = await setup();
    await item(1, 65535);
    await item(2, 131070);
    await item(3, (65535 + 131070) / 2);
    const { rows } = await admin.query<{ sequence_id: number; sort_order: number }>(
      `SELECT sequence_id, sort_order FROM app.pm_work_items WHERE tenant_id = $1 AND project_id = $2
        ORDER BY sort_order`,
      [scope.tenantId, projectId],
    );
    expect(rows).toEqual([
      { sequence_id: 1, sort_order: 65535 },
      { sequence_id: 3, sort_order: 98302.5 },
      { sequence_id: 2, sort_order: 131070 },
    ]);
    for (const bad of ['NaN', 'Infinity', '0']) {
      await expect(item(9, bad)).rejects.toMatchObject(CHECK('pm_work_items_sort_order_check'));
    }
    await expect(item(1, 1)).rejects.toMatchObject({
      code: '23505',
      constraint: 'pm_work_items_tenant_org_project_sequence_unique',
    });
  });

  it('never makes an item its own parent or relates it to itself', async () => {
    const { scope, projectId, item } = await setup();
    const a = await item(1, 1);
    const b = await item(2, 2, a);
    await expect(
      exec(scope, 'UPDATE app.pm_work_items SET parent_id = id WHERE id = $1', [a]),
    ).rejects.toMatchObject(CHECK('pm_work_items_parent_check'));
    const relate = (x: string, y: string) =>
      exec(
        scope,
        `INSERT INTO app.pm_work_item_relations
           (tenant_id, organization_id, project_id, work_item_id, related_work_item_id, relation_type)
         VALUES ($1, $2, $3, $4, $5, 'blocked_by')`,
        [scope.tenantId, scope.organizationId, projectId, x, y],
      );
    await expect(relate(a, a)).rejects.toMatchObject(CHECK('pm_work_item_relations_self_check'));
    await expect(relate(b, a)).resolves.toBe('');
  });

  it("keeps an item's state and parent within its project", async () => {
    const { scope, item, pmUserId } = await setup();
    const other = await newProject(scope);
    const otherState = await exec(
      scope,
      `INSERT INTO app.pm_states (tenant_id, organization_id, project_id, name, "group", color)
       VALUES ($1, $2, $3, 'Backlog', 'backlog', '#A3A3A3') RETURNING id`,
      [scope.tenantId, scope.organizationId, other.projectId],
    );
    const a = await item(1, 1);
    await expect(
      exec(scope, 'UPDATE app.pm_work_items SET state_id = $2 WHERE id = $1', [a, otherState]),
    ).rejects.toMatchObject(FK('pm_work_items_state_fk'));
    expect(pmUserId).toMatch(/[0-9a-f-]{36}/);
  });

  it('assigns a work item only to a member of the project team', async () => {
    const { scope, projectId, item } = await setup();
    const a = await item(1, 1);
    const member = await staffUser(scope);
    const outsider = await staffUser(scope);
    await exec(
      scope,
      `INSERT INTO app.project_team_members (tenant_id, organization_id, project_id, user_id, project_role)
       VALUES ($1, $2, $3, $4, 'Engineer')`,
      [scope.tenantId, scope.organizationId, projectId, member],
    );
    const assign = (userId: string) =>
      exec(
        scope,
        `INSERT INTO app.pm_work_item_assignees (tenant_id, organization_id, project_id, work_item_id, user_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [scope.tenantId, scope.organizationId, projectId, a, userId],
      );
    await expect(assign(outsider)).rejects.toMatchObject(
      FK('pm_work_item_assignees_team_member_fk'),
    );
    await expect(assign(member)).resolves.toBe('');
  });

  it('saves a view only for a project, and only with a known layout (PmSavedViewDto)', async () => {
    const { scope, projectId, pmUserId } = await setup();
    const view = (project: string | null, displayFilters: string) =>
      exec(
        scope,
        `INSERT INTO app.pm_saved_views (tenant_id, organization_id, project_id, name, display_filters, owned_by)
         VALUES ($1, $2, $3, 'My board', $4::jsonb, $5) RETURNING id`,
        [scope.tenantId, scope.organizationId, project, displayFilters, pmUserId],
      );
    const kanban = JSON.stringify({ layout: 'kanban' });
    await expect(view(null, kanban)).rejects.toMatchObject({ code: '23502' });
    for (const displayFilters of ['{}', JSON.stringify({ layout: 'board' })]) {
      await expect(view(projectId, displayFilters), displayFilters).rejects.toMatchObject(
        CHECK('pm_saved_views_layout_check'),
      );
    }
    await expect(view(projectId, kanban)).resolves.toMatch(/[0-9a-f-]{36}/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Grants and workflow seeds, on a database migrated through 0223 that already has tenants (then through 0226).
// ---------------------------------------------------------------------------------------------------------------

describe('0224 and 0226 grants and workflow seeds on live tenants', () => {
  let seedDb: TestDatabase;
  let owner: Pool;
  const folders: string[] = [];
  let running: TenantWithEntity;
  let customised: TenantWithEntity;
  let onDefaults: TenantWithEntity;
  let customisedVersion = 0;
  let runningVersion = 0;
  /** An entity whose project_budget workflow exists before 0224, with a spec of its own. */
  const OWN_SPEC = { documentType: 'project_budget', steps: [], rules: [], marker: 'own' };

  async function inOwnerTx(
    org: TenantWithEntity,
    fn: (c: PoolClient) => Promise<void>,
  ): Promise<void> {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `SELECT set_config('bos.actor_kind', 'system', true),
                set_config('bos.actor_id', 'projects-migration-test', true),
                set_config('bos.correlation_id', $1, true),
                set_config('bos.tenant_id', $2, true),
                set_config('bos.organization_id', $3, true)`,
        [randomUUID(), org.tenantId, org.organizationId],
      );
      await fn(c);
      await c.query('COMMIT');
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }
  }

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

  async function version(org: TenantWithEntity): Promise<number | undefined> {
    const { rows } = await owner.query<{ version: string }>(
      'SELECT version FROM app.authz_versions WHERE tenant_id = $1',
      [org.tenantId],
    );
    return rows[0] === undefined ? undefined : Number(rows[0].version);
  }

  async function grantRows(org: TenantWithEntity, where = 'true') {
    const { rows } = await owner.query<{
      role_key: string;
      permission: string;
      scope: string;
      seeded: boolean;
    }>(
      `SELECT role_key, permission, scope, seeded FROM app.role_permissions
        WHERE tenant_id = $1 AND (${where}) ORDER BY role_key, permission`,
      [org.tenantId],
    );
    return rows;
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
    await migrateThrough('0223_audit_entity_user_actors');

    running = await createTenantWithEntity(owner);
    customised = await createTenantWithEntity(owner);
    onDefaults = await createTenantWithEntity(owner);
    for (const [org, rows] of [
      [running, [['management', 'memo.read', 'all']]],
      [
        customised,
        [
          ['finance', 'project.cost.read', 'own'],
          ['customer_admin', 'portal.invoice.read', 'customer_org'],
        ],
      ],
    ] as const) {
      await inOwnerTx(org, async (c) => {
        for (const [roleKey, permission, scope] of rows) {
          await c.query(
            'INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope) VALUES ($1, $2, $3, $4)',
            [org.tenantId, roleKey, permission, scope],
          );
        }
        await c.query('INSERT INTO app.authz_versions (tenant_id, version) VALUES ($1, 5)', [
          org.tenantId,
        ]);
      });
    }
    // Workflows: `running` has one (so it gets the P5 ones), `customised` already has its own project_budget,
    // `onDefaults` has none.
    for (const [org, key, spec] of [
      [running, 'quotation_version', { documentType: 'quotation_version', steps: [], rules: [] }],
      [
        customised,
        'quotation_version',
        { documentType: 'quotation_version', steps: [], rules: [] },
      ],
      [customised, 'project_budget', OWN_SPEC],
    ] as const) {
      await inOwnerTx(org, async (c) => {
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
      });
    }
    runningVersion = (await version(running))!;
    customisedVersion = (await version(customised))!;

    await migrateThrough(TAG_LIFECYCLE);
  }, 240_000);

  afterAll(async () => {
    await owner?.end();
    await seedDb?.drop();
    for (const folder of folders) await rm(folder, { recursive: true, force: true });
  });

  it('grants every role its P5 permissions and customer_admin all of its own, seeded, once', async () => {
    const p5 = await grantRows(running, `role_key <> 'management' OR permission <> 'memo.read'`);
    expect(p5).toHaveLength(201);
    expect(p5.every((r) => r.seeded)).toBe(true);
    expect(p5.filter((r) => r.role_key === 'founder')).toHaveLength(46);
    expect(
      p5.filter((r) => r.role_key === 'customer_admin').map((r) => `${r.permission}:${r.scope}`),
    ).toEqual(
      [
        'portal.change_request.approve',
        'portal.change_request.submit',
        'portal.document.upload',
        'portal.invoice.read',
        'portal.payment.submit',
        'portal.project.comment',
        'portal.project.read',
        'portal.quotation.read',
        'portal.quotation.respond',
        'portal.uat.sign_off',
        'portal.users.manage',
      ].map((p) => `${p}:customer_org`),
    );
    expect(p5.filter((r) => r.role_key === 'customer_user').map((r) => r.permission)).toEqual([
      'portal.change_request.submit',
      'portal.document.upload',
      'portal.project.comment',
      'portal.project.read',
    ]);
    expect(
      p5.filter((r) => r.permission === 'change_request.apply').map((r) => r.role_key),
    ).toEqual(['accountant', 'finance', 'founder']);
    expect(await version(running)).toBe(runningVersion + 1);
  });

  it("keeps a role's own row and writes nothing for a tenant on the code defaults", async () => {
    expect(
      await grantRows(customised, `role_key = 'finance' AND permission = 'project.cost.read'`),
    ).toEqual([
      { role_key: 'finance', permission: 'project.cost.read', scope: 'own', seeded: false },
    ]);
    expect(
      await grantRows(
        customised,
        `role_key = 'customer_admin' AND permission = 'portal.invoice.read'`,
      ),
    ).toEqual([
      {
        role_key: 'customer_admin',
        permission: 'portal.invoice.read',
        scope: 'customer_org',
        seeded: false,
      },
    ]);
    expect(await version(customised)).toBe(customisedVersion + 1);
    expect(await grantRows(onDefaults)).toEqual([]);
    expect(await version(onDefaults)).toBeUndefined();
  });

  it('publishes v1 of the three P5 workflows for an entity with workflows, with the AD8 Founder split', async () => {
    for (const [key, name] of [
      ['project_budget', 'Project budget'],
      ['change_request', 'Change request'],
      ['uat_waiver', 'Acceptance testing waiver'],
    ] as const) {
      const rows = await workflow(running, key);
      expect(rows).toHaveLength(1);
      const [row] = rows;
      expect(row).toMatchObject({
        name,
        document_type: key,
        status: 'published',
        version: 1,
        current: true,
      });
      const spec = row!.spec as {
        documentType: string;
        distinctApprovers: boolean;
        rules: { id: string; when: unknown; add: { role: string } }[];
      };
      expect(spec.documentType).toBe(key);
      expect(spec.distinctApprovers).toBe(true);
      const founder = spec.rules.find((r) => r.id === 'founder');
      const second = spec.rules.find((r) => r.id === 'management_second');
      expect(founder?.add.role).toBe('founder');
      expect(founder?.when).toEqual({
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      });
      expect(second?.add.role).toBe('management');
      expect(second?.when).toEqual({
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      });
    }
    const changeRequest = (await workflow(running, 'change_request'))[0]!.spec as {
      steps: { role: string }[];
      rules: { id: string }[];
    };
    expect(changeRequest.steps.map((s) => s.role)).toEqual(['finance']);
    expect(changeRequest.rules.map((r) => r.id)).toEqual([
      'management',
      'founder',
      'management_second',
    ]);
  });

  it("leaves an entity's own workflow alone and seeds none for an entity without workflows", async () => {
    const own = await workflow(customised, 'project_budget');
    expect(own).toHaveLength(1);
    expect(own[0]!.spec).toEqual(OWN_SPEC);
    expect(await workflow(customised, 'uat_waiver')).toHaveLength(1);
    expect(await workflow(onDefaults, 'project_budget')).toEqual([]);
  });

  it('publishes v1 of project_cancellation (0226) for every entity with workflows, Management alone', async () => {
    for (const org of [running, customised]) {
      const rows = await workflow(org, 'project_cancellation');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        name: 'Project cancellation',
        document_type: 'project_cancellation',
        status: 'published',
        version: 1,
        current: true,
      });
      expect(rows[0]!.spec).toEqual({
        documentType: 'project_cancellation',
        steps: [
          {
            id: 'management',
            kind: 'role',
            role: 'management',
            reason: 'Base route: Management approves every project cancellation',
          },
        ],
        rules: [],
        distinctApprovers: true,
        sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
      });
    }
    expect(await workflow(onDefaults, 'project_cancellation')).toEqual([]);
  });
});
