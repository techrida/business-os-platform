// Migration 0224 (packages/db/migrations/0224_p5_projects_core.sql) writes, for databases that existed before it,
// what this tool seeds for new ones: the P5 role grants and v1 of the project_budget, change_request and uat_waiver
// workflows; migration 0226 (0226_p5_project_lifecycle.sql) adds v1 of project_cancellation the same way, and
// migration 0227 (0227_p5_timesheet_workflow.sql) does the same for v1 of timesheet_entry. The SQL
// cannot import anything, so it holds literal copies. This test is the drift alarm between them:
//   * the grant rows are exactly DEFAULT_ROLE_PERMISSIONS's P5 permissions (every role), plus every grant of
//     customer_admin (its pre-P5 portal ones too, since a tenant with rows reads no code default for a role
//     without rows) except its own profile picture, which 0239 writes for every portal role;
//   * the workflow specs are exactly this tool's copies (which apps/api's workflow-seed-parity test pins to the
//     API's P5_WORKFLOW_SEEDS), with the same keys and names as the seed. Migration 0302 rewords the uat_waiver
//     labels: 0224 holds the old copy, 0302's v_new is this tool's copy.
import { readFileSync } from 'node:fs';

import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, WorkflowSpecSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  CHANGE_REQUEST_WORKFLOW_SPEC,
  PROJECT_BUDGET_WORKFLOW_SPEC,
  PROJECT_CANCELLATION_WORKFLOW_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC,
  UAT_WAIVER_WORKFLOW_SPEC,
} from './workflow-specs.js';

const SQL = readFileSync(
  new URL('../../../packages/db/migrations/0224_p5_projects_core.sql', import.meta.url),
  'utf8',
);
const SQL_LIFECYCLE = readFileSync(
  new URL('../../../packages/db/migrations/0226_p5_project_lifecycle.sql', import.meta.url),
  'utf8',
);
const SQL_0227 = readFileSync(
  new URL('../../../packages/db/migrations/0227_p5_timesheet_workflow.sql', import.meta.url),
  'utf8',
);
const SQL_LABELS = readFileSync(
  new URL('../../../packages/db/migrations/0302_uat_waiver_labels.sql', import.meta.url),
  'utf8',
);

/** The P5 block of PERMISSIONS: from the first to the last P5 permission. P7 lanes append their keys after it. */
const FIRST_P5_PERMISSION = 'project.handover.read';
const LAST_P5_PERMISSION = 'portal.users.manage';
/** Commercial's P7 permissions (C00) are granted by 0340, not 0224. */
const COMMERCIAL_P7_PERMISSIONS: ReadonlySet<string> = new Set([
  'comments.moderate',
  'reports.commercial.read',
  'reports.export',
  'templates.manage',
  'contract.read',
  'contract.draft',
  'contract.submit',
  'contract.send',
  'contract.sign',
  'contract.terminate',
  'portal.contract.read',
  'portal.contract.sign',
  'project.billing_rates.manage',
  'receivables.hold.manage',
  'receivables.reminder.send',
]);

function sqlGrants(): string[] {
  const block =
    /INSERT INTO app\.role_permissions[\s\S]*?FROM \(VALUES\n([\s\S]*?)\n\s*\) AS grants/.exec(SQL);
  if (!block) throw new Error('no grant VALUES block in 0224');
  return (block[1] ?? '').split('\n').map((line) => {
    const m = /^\s*\('(\w+)', '([\w.]+)', '(\w+)'\),?$/.exec(line);
    if (!m) throw new Error(`unparsed grant row: ${line}`);
    return `${m[1] ?? ''}:${m[2] ?? ''}:${m[3] ?? ''}`;
  });
}

function sqlWorkflows(sql = SQL): { ord: number; key: string; name: string; spec: unknown }[] {
  return [...sql.matchAll(/\((\d+), '(\w+)', '([^']+)', '(\{[\s\S]*?\n\})'::jsonb\)/g)].map(
    (m) => ({
      ord: Number(m[1]),
      key: m[2] ?? '',
      name: m[3] ?? '',
      spec: JSON.parse((m[4] ?? '').replaceAll("''", "'")) as unknown,
    }),
  );
}

function labelsSpec(name: 'v_old' | 'v_new'): unknown {
  const match = new RegExp(`${name} jsonb := '([^']+)'::jsonb;`).exec(SQL_LABELS);
  if (!match) throw new Error(`${name} not found in migration 0302`);
  return JSON.parse(match[1]!) as unknown;
}

describe('migration 0224 against the seed', () => {
  it('grants exactly the P5 permissions of DEFAULT_ROLE_PERMISSIONS and all of customer_admin', () => {
    const start = PERMISSIONS.indexOf(FIRST_P5_PERMISSION);
    expect(start).toBeGreaterThan(0);
    const p5 = new Set<string>(
      PERMISSIONS.slice(start, PERMISSIONS.indexOf(LAST_P5_PERMISSION) + 1),
    );
    const expected: string[] = [];
    for (const [role, grants] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      for (const [permission, scope] of Object.entries(grants as Record<string, string>)) {
        if (COMMERCIAL_P7_PERMISSIONS.has(permission)) continue;
        // customer_admin's own picture came later, with the other portal roles' (0239).
        if (permission === 'profile.avatar.write' && role === 'customer_admin') continue;
        if (p5.has(permission) || role === 'customer_admin') {
          expected.push(`${role}:${permission}:${scope}`);
        }
      }
    }
    const rows = sqlGrants();
    expect(new Set(rows).size).toBe(rows.length);
    expect([...rows].sort()).toEqual(expected.sort());
  });

  it('seeds the same three workflow specs, keys and names as the seed', () => {
    expect(sqlWorkflows()).toEqual([
      { ord: 1, key: 'project_budget', name: 'Project budget', spec: PROJECT_BUDGET_WORKFLOW_SPEC },
      { ord: 2, key: 'change_request', name: 'Change request', spec: CHANGE_REQUEST_WORKFLOW_SPEC },
      {
        ord: 3,
        key: 'uat_waiver',
        name: 'Acceptance testing waiver',
        spec: labelsSpec('v_old'),
      },
    ]);
    for (const { key, spec } of sqlWorkflows()) {
      // The seed stores the parsed (defaulted) form; the migration stores the literal. They must be the same JSON.
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});

describe('0302 UAT waiver labels', () => {
  it('publishes this tool’s UAT waiver spec', () => {
    const vNew = labelsSpec('v_new');
    expect(vNew).toEqual(UAT_WAIVER_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(vNew)).toStrictEqual(vNew);
  });
});

describe('migration 0226 against the seed', () => {
  it('seeds the same project_cancellation workflow spec, key and name as the seed', () => {
    const workflows = sqlWorkflows(SQL_LIFECYCLE);
    expect(workflows).toEqual([
      {
        ord: 1,
        key: 'project_cancellation',
        name: 'Project cancellation',
        spec: PROJECT_CANCELLATION_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of workflows) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});

describe('migration 0227 against the seed', () => {
  it('seeds the same timesheet workflow spec, key and name in 0227 as the seed', () => {
    expect(sqlWorkflows(SQL_0227)).toEqual([
      {
        ord: 1,
        key: 'timesheet_entry',
        name: 'Timesheet entry',
        spec: TIMESHEET_ENTRY_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of sqlWorkflows(SQL_0227)) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});
