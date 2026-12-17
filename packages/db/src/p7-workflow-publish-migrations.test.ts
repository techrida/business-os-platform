// P7 workflow-publish migrations (0441, 0451, 0596, 0622, 0626, 0651) on real Postgres:
// each publishes its workflow(s) once per entity that already has workflows, leaves empty entities
// and entities with custom definitions alone, and is idempotent on rerun.
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  FX_RATE_CORRECTION_WORKFLOW_SPEC,
  FX_REVALUATION_WORKFLOW_SPEC,
} from '../../../tools/seed-zitadel/src/workflow-specs.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import {
  migrateWhere,
  publishedWorkflows,
  rerunMigration,
  seedWorkflow,
  workflowDefinitionCount,
} from './testing/migration-harness.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

interface ExpectedWorkflow {
  key: string;
  name: string;
  customName?: string;
  exactSpec?: Record<string, unknown>;
  matchSpec?: Record<string, unknown>;
  stepRoles?: string[];
}

interface MigrationCase {
  label: string;
  migration: number;
  file: string;
  auditActor?: string;
  rerunTwice?: boolean;
  workflows: readonly ExpectedWorkflow[];
}

const CASES: readonly MigrationCase[] = [
  {
    label: '0441 expense claim workflow',
    migration: 441,
    file: '0441_expense_claim_workflow.sql',
    rerunTwice: true,
    workflows: [
      {
        key: 'expense_claim',
        name: 'Expense claim',
        matchSpec: {
          documentType: 'expense_claim',
          distinctApprovers: true,
          steps: [
            { id: 'line_manager', kind: 'fact_user', fact: 'lineManagerUserId' },
            { id: 'accountant', kind: 'role', role: 'accountant' },
            { id: 'finance', kind: 'role', role: 'finance' },
          ],
        },
      },
    ],
  },
  {
    label: '0451 travel advance workflow',
    migration: 451,
    file: '0451_travel_advance_workflow.sql',
    rerunTwice: true,
    workflows: [
      {
        key: 'travel_advance',
        name: 'Travel advance',
        matchSpec: {
          documentType: 'travel_advance',
          distinctApprovers: true,
          steps: [
            { id: 'line_manager', kind: 'fact_user', fact: 'lineManagerUserId' },
            { id: 'accountant', kind: 'role', role: 'accountant' },
            { id: 'finance', kind: 'role', role: 'finance' },
          ],
        },
      },
    ],
  },
  {
    label: '0596 employee salary change workflow',
    migration: 596,
    file: '0596_employee_salary_change_workflow.sql',
    auditActor: 'system:migration-0596',
    workflows: [
      {
        key: 'employee_salary_change',
        name: 'Salary change',
        customName: 'Our own salary approval',
        stepRoles: ['finance', 'founder'],
      },
    ],
  },
  {
    label: '0622 fx workflows',
    migration: 622,
    file: '0622_fx_workflows.sql',
    auditActor: 'system:migration-0622',
    workflows: [
      {
        key: 'fx_rate_correction',
        name: 'Exchange rate correction',
        customName: 'Our own rate correction approval',
        exactSpec: FX_RATE_CORRECTION_WORKFLOW_SPEC as Record<string, unknown>,
      },
      {
        key: 'fx_revaluation',
        name: 'Currency revaluation',
        customName: 'Our own revaluation approval',
        exactSpec: FX_REVALUATION_WORKFLOW_SPEC as Record<string, unknown>,
      },
    ],
  },
  {
    label: '0626 asset workflows',
    migration: 626,
    file: '0626_asset_workflows.sql',
    workflows: [
      {
        key: 'asset_depreciation_run',
        name: 'Depreciation run',
        customName: 'Our depreciation workflow',
        stepRoles: ['finance'],
      },
      {
        key: 'asset_disposal',
        name: 'Asset disposal',
        customName: 'Our disposal workflow',
        stepRoles: ['finance', 'management'],
      },
    ],
  },
  {
    label: '0651 payroll run workflow',
    migration: 651,
    file: '0651_payroll_run_workflow.sql',
    auditActor: 'system:migration-0651',
    workflows: [
      {
        key: 'payroll_run',
        name: 'Payroll run',
        customName: 'Our own payroll approval',
        stepRoles: ['finance', 'founder'],
      },
    ],
  },
];

describe.each(CASES)('$label', (spec) => {
  const keys = spec.workflows.map((w) => w.key);
  let testDb: TestDatabase;
  let pool: Pool;
  let withWorkflows: TenantWithEntity;
  let withoutWorkflows: TenantWithEntity;
  let customScopes: { workflow: ExpectedWorkflow; scope: TenantWithEntity }[];

  beforeAll(async () => {
    testDb = await createTestDatabase({ migrated: false });
    await migrateWhere(testDb.ownerUrl, (n) => n < spec.migration, `bos-${spec.migration}-`);
    pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });

    withWorkflows = await createTenantWithEntity(pool);
    await seedWorkflow(pool, withWorkflows, 'test_memo', 'Memo approval');
    withoutWorkflows = await createTenantWithEntity(pool);

    customScopes = [];
    for (const wf of spec.workflows) {
      if (wf.customName !== undefined) {
        const scope = await createTenantWithEntity(pool);
        await seedWorkflow(pool, scope, wf.key, wf.customName);
        customScopes.push({ workflow: wf, scope });
      }
    }

    await migrateWhere(testDb.ownerUrl, (n) => n <= spec.migration, `bos-${spec.migration}-`);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    await testDb?.drop();
  });

  it('publishes workflows for an entity with workflows', async () => {
    const rows = await publishedWorkflows(pool, withWorkflows, keys);
    expect(rows).toHaveLength(spec.workflows.length);

    for (const wf of spec.workflows) {
      const row = rows.find((r) => r.key === wf.key);
      expect(row).toBeDefined();
      expect(row).toMatchObject({
        key: wf.key,
        name: wf.name,
        document_type: wf.key,
        version: 1,
        status: 'published',
        current: true,
        ...(wf.exactSpec !== undefined ? { spec: wf.exactSpec } : {}),
        ...(wf.matchSpec !== undefined ? { spec: wf.matchSpec } : {}),
      });
      if (wf.stepRoles !== undefined) {
        expect(row?.spec['documentType']).toBe(wf.key);
        expect((row?.spec['steps'] as { role: string }[]).map((step) => step.role)).toEqual(
          wf.stepRoles,
        );
      }
    }
    expect(await workflowDefinitionCount(pool, withWorkflows)).toBe(1 + spec.workflows.length);

    if (spec.auditActor !== undefined) {
      const { rows: audited } = await pool.query<{ tenant_id: string }>(
        `SELECT DISTINCT tenant_id FROM audit.audit_events
          WHERE actor_id = $1 AND entity_type = 'workflow_definitions'`,
        [spec.auditActor],
      );
      const expectedTenants = [
        withWorkflows.tenantId,
        ...(spec.workflows.length > 1 ? customScopes.map((c) => c.scope.tenantId) : []),
      ].sort();
      expect(audited.map((r) => r.tenant_id).sort()).toEqual(expectedTenants);
    }
  });

  it('leaves empty or customized entities alone and is idempotent on rerun', async () => {
    expect(await workflowDefinitionCount(pool, withoutWorkflows)).toBe(0);
    expect(await publishedWorkflows(pool, withoutWorkflows, keys)).toEqual([]);

    for (const { workflow, scope } of customScopes) {
      expect(await workflowDefinitionCount(pool, scope)).toBe(spec.workflows.length);
      const rows = await publishedWorkflows(pool, scope, keys);
      expect(rows.find((r) => r.key === workflow.key)?.name).toBe(workflow.customName);
      for (const other of spec.workflows) {
        if (other.key !== workflow.key) {
          expect(rows.find((r) => r.key === other.key)?.name).toBe(other.name);
        }
      }
    }

    const before = await publishedWorkflows(pool, withWorkflows, keys);
    await rerunMigration(pool, spec.file);
    if (spec.rerunTwice) {
      await rerunMigration(pool, spec.file);
      await migrateWhere(testDb.ownerUrl, (n) => n <= spec.migration, `bos-${spec.migration}-`);
    }

    expect(await publishedWorkflows(pool, withWorkflows, keys)).toEqual(before);
    expect(await workflowDefinitionCount(pool, withWorkflows)).toBe(1 + spec.workflows.length);
    expect(await workflowDefinitionCount(pool, withoutWorkflows)).toBe(0);
    for (const { scope } of customScopes) {
      expect(await workflowDefinitionCount(pool, scope)).toBe(spec.workflows.length);
    }
  });
});
