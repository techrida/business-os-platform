// Migration 0345 (packages/db/migrations/0345_finance_permissions.sql) writes, for databases that existed before it,
// the Finance grants this tool seeds for new ones. The SQL cannot import anything, so it holds a literal copy. This
// test is the drift alarm: its rows are exactly DEFAULT_ROLE_PERMISSIONS restricted to FINANCE_P7_PERMISSIONS, for
// every role, the Founder included.
import { readFileSync } from 'node:fs';

import {
  DEFAULT_ROLE_PERMISSIONS,
  FINANCE_P7_PERMISSIONS,
  WorkflowSpecSchema,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC,
  ASSET_DISPOSAL_WORKFLOW_SPEC,
  BANK_RECONCILIATION_WORKFLOW_SPEC,
  EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC,
  GL_CONFIG_CHANGE_WORKFLOW_SPEC,
  GL_MANUAL_JOURNAL_WORKFLOW_SPEC,
  GL_PERIOD_REOPEN_WORKFLOW_SPEC,
  GL_RULE_SET_WORKFLOW_SPEC,
  FX_RATE_CORRECTION_WORKFLOW_SPEC,
  FX_REVALUATION_WORKFLOW_SPEC,
  PAYROLL_RUN_WORKFLOW_SPEC,
} from './workflow-specs.js';

const SQL = readFileSync(
  new URL('../../../packages/db/migrations/0345_finance_permissions.sql', import.meta.url),
  'utf8',
);

function sqlGrants(): string[] {
  const block =
    /INSERT INTO app\.role_permissions[\s\S]*?FROM \(VALUES\n([\s\S]*?)\n\s*\) AS grants/.exec(SQL);
  if (!block) throw new Error('no grant VALUES block in 0345');
  return (block[1] ?? '').split('\n').map((line) => {
    const m = /^\s*\('(\w+)', '([\w.]+)', '(\w+)'\),?$/.exec(line);
    if (!m) throw new Error(`unparsed grant row: ${line}`);
    return `${m[1] ?? ''}:${m[2] ?? ''}:${m[3] ?? ''}`;
  });
}

describe('migration 0345 against the seed', () => {
  it('grants exactly the Finance keys of DEFAULT_ROLE_PERMISSIONS, for every role', () => {
    const finance = new Set<string>(FINANCE_P7_PERMISSIONS);
    const expected: string[] = [];
    for (const [role, grants] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      for (const [permission, scope] of Object.entries(grants as Record<string, string>)) {
        if (finance.has(permission)) expected.push(`${role}:${permission}:${scope}`);
      }
    }
    const rows = sqlGrants();
    expect(new Set(rows).size).toBe(rows.length);
    expect(rows).toHaveLength(92);
    expect([...rows].sort()).toEqual([...expected].sort());
  });
});

const SQL_0546 = readFileSync(
  new URL('../../../packages/db/migrations/0546_gl_rule_set_workflow.sql', import.meta.url),
  'utf8',
);

function sqlWorkflows(sql: string): { ord: number; key: string; name: string; spec: unknown }[] {
  return [...sql.matchAll(/\((\d+), '(\w+)', '([^']+)', '(\{[\s\S]*?\n\})'::jsonb\)/g)].map(
    (m) => ({
      ord: Number(m[1]),
      key: m[2] ?? '',
      name: m[3] ?? '',
      spec: JSON.parse((m[4] ?? '').replaceAll("''", "'")) as unknown,
    }),
  );
}

describe('migration 0546 against the seed', () => {
  it('seeds the same gl_rule_set workflow spec, key and name as the seed', () => {
    const workflows = sqlWorkflows(SQL_0546);
    expect(workflows).toEqual([
      {
        ord: 1,
        key: 'gl_rule_set',
        name: 'Posting rules approval',
        spec: GL_RULE_SET_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of workflows) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});

const SQL_0536 = readFileSync(
  new URL('../../../packages/db/migrations/0536_gl_config_change_workflow.sql', import.meta.url),
  'utf8',
);

describe('migration 0536 against the seed', () => {
  it('seeds the same gl_config_change workflow spec, key and name as the seed', () => {
    const workflows = sqlWorkflows(SQL_0536);
    expect(workflows).toEqual([
      {
        ord: 1,
        key: 'gl_config_change',
        name: 'Chart of accounts change',
        spec: GL_CONFIG_CHANGE_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of workflows) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});

const SQL_0541 = readFileSync(
  new URL('../../../packages/db/migrations/0541_gl_period_reopen_workflow.sql', import.meta.url),
  'utf8',
);

describe('migration 0541 against the seed', () => {
  it('seeds the same gl_period_reopen workflow spec, key and name as the seed', () => {
    const workflows = sqlWorkflows(SQL_0541);
    expect(workflows).toEqual([
      {
        ord: 1,
        key: 'gl_period_reopen',
        name: 'Period reopen',
        spec: GL_PERIOD_REOPEN_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of workflows) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});

const SQL_0622 = readFileSync(
  new URL('../../../packages/db/migrations/0622_fx_workflows.sql', import.meta.url),
  'utf8',
);

describe('migration 0622 against the seed', () => {
  it('seeds the same fx workflow specs, keys and names as the seed', () => {
    const workflows = sqlWorkflows(SQL_0622);
    expect(workflows).toEqual([
      {
        ord: 1,
        key: 'fx_rate_correction',
        name: 'Exchange rate correction',
        spec: FX_RATE_CORRECTION_WORKFLOW_SPEC,
      },
      {
        ord: 2,
        key: 'fx_revaluation',
        name: 'Currency revaluation',
        spec: FX_REVALUATION_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of workflows) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});

const SQL_0601 = readFileSync(
  new URL('../../../packages/db/migrations/0601_gl_manual_journal_workflow.sql', import.meta.url),
  'utf8',
);

describe('migration 0601 against the seed', () => {
  it('seeds the same gl_manual_journal workflow spec, key and name as the seed', () => {
    const workflows = sqlWorkflows(SQL_0601);
    expect(workflows).toEqual([
      {
        ord: 1,
        key: 'gl_manual_journal',
        name: 'Manual journal approval',
        spec: GL_MANUAL_JOURNAL_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of workflows) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});

const SQL_0626 = readFileSync(
  new URL('../../../packages/db/migrations/0626_asset_workflows.sql', import.meta.url),
  'utf8',
);

describe('migration 0626 against the seed', () => {
  it('seeds the same asset workflow specs, keys and names as the seed', () => {
    const workflows = sqlWorkflows(SQL_0626);
    expect(workflows).toEqual([
      {
        ord: 1,
        key: 'asset_depreciation_run',
        name: 'Depreciation run',
        spec: ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC,
      },
      {
        ord: 2,
        key: 'asset_disposal',
        name: 'Asset disposal',
        spec: ASSET_DISPOSAL_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of workflows) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});

const SQL_0636 = readFileSync(
  new URL('../../../packages/db/migrations/0636_bank_reconciliation_workflow.sql', import.meta.url),
  'utf8',
);

describe('migration 0636 against the seed', () => {
  it('P1 seeds the same bank_reconciliation workflow spec, key and name as the seed', () => {
    const workflows = sqlWorkflows(SQL_0636);
    expect(workflows).toEqual([
      {
        ord: 1,
        key: 'bank_reconciliation',
        name: 'Bank reconciliation approval',
        spec: BANK_RECONCILIATION_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of workflows) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});

const SQL_0596 = readFileSync(
  new URL(
    '../../../packages/db/migrations/0596_employee_salary_change_workflow.sql',
    import.meta.url,
  ),
  'utf8',
);

describe('migration 0596 against the seed', () => {
  it('seeds the same employee_salary_change workflow spec, key and name as the seed', () => {
    const workflows = sqlWorkflows(SQL_0596);
    expect(workflows).toEqual([
      {
        ord: 1,
        key: 'employee_salary_change',
        name: 'Salary change',
        spec: EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of workflows) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});

const SQL_0651 = readFileSync(
  new URL('../../../packages/db/migrations/0651_payroll_run_workflow.sql', import.meta.url),
  'utf8',
);

describe('migration 0651 against the seed', () => {
  it('seeds the same payroll_run workflow spec, key and name as the seed', () => {
    const workflows = sqlWorkflows(SQL_0651);
    expect(workflows).toEqual([
      {
        ord: 1,
        key: 'payroll_run',
        name: 'Payroll run',
        spec: PAYROLL_RUN_WORKFLOW_SPEC,
      },
    ]);
    for (const { key, spec } of workflows) {
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
    }
  });
});
