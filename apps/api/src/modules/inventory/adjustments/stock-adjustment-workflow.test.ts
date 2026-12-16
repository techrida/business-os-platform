import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  DEFAULT_ROLE_PERMISSIONS,
  STOCK_ADJUSTMENT_DOCUMENT_TYPE,
  WorkflowSpecSchema,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Pool } from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { STOCK_ADJUSTMENT_WORKFLOW_SPEC } from './stock-adjustment.rules';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const MIGRATION_0776 = join(
  __dirname,
  '../../../../../../packages/db/migrations/0776_stock_adjustment_workflow.sql',
);

let testDb: TestDatabase | undefined;
let ownerPool: Pool | undefined;

afterAll(async () => {
  await ownerPool?.end();
  await testDb?.drop();
});

describe('STOCK_ADJUSTMENT_WORKFLOW_SPEC', () => {
  it('the spec is valid and migration 0776 publishes it word for word', () => {
    const spec = WorkflowSpecSchema.parse(STOCK_ADJUSTMENT_WORKFLOW_SPEC);
    expect(spec.documentType).toBe(STOCK_ADJUSTMENT_DOCUMENT_TYPE);
    expect(spec.steps).toEqual([expect.objectContaining({ kind: 'role', role: 'finance' })]);
    expect(spec.rules).toHaveLength(1);
    const rule = spec.rules?.[0];
    expect(rule?.when).toEqual({ all: [{ field: 'needsManagement', op: 'eq', value: true }] });
    expect(rule?.add).toEqual(expect.objectContaining({ kind: 'role', role: 'management' }));

    const sqlText = readFileSync(MIGRATION_0776, 'utf8');
    const literal = /spec constant jsonb := '([\s\S]*?)'::jsonb;/.exec(sqlText)?.[1];
    expect(literal).toBeDefined();
    expect(JSON.parse(literal!)).toStrictEqual(STOCK_ADJUSTMENT_WORKFLOW_SPEC);
  });

  it('no role gets approvals.requests.act from this unit', async () => {
    expect(DEFAULT_ROLE_PERMISSIONS.operations_head['approvals.requests.act']).toBeUndefined();

    const sqlText = readFileSync(MIGRATION_0776, 'utf8');
    expect(sqlText).not.toContain('role_permissions');

    testDb = await createTestDatabase();
    ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
    const { rows } = await ownerPool.query<{ count: string }>(
      `SELECT count(*) AS count
         FROM app.role_permissions
        WHERE role_key = 'operations_head'
          AND permission = 'approvals.requests.act'`,
    );
    expect(Number(rows[0]?.count ?? -1)).toBe(0);
  });
});
