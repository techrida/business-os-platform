// The timesheet_entry workflow keeps a fixed shape (D-P5-11, P7 H08): version 1 sends stage 1 to the department head,
// version 2 to the person the lineManagerUserId fact names. Both save through ApprovalsAdminService.createWorkflow,
// the only public path into parseSpec. Real Postgres (needs Docker). Run:
//   pnpm --filter @bos/api exec vitest run src/modules/approvals/timesheet-shape.test.ts
import { PERMISSIONS, type Permission, type Scope, type WorkflowSpec } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { BadRequestException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import {
  TIMESHEET_ENTRY_WORKFLOW_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC_V2,
} from '../access-settings/access-catalogue';
import { ApprovalsAdminService } from './admin.service';
import type { Caller } from './ports';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const MESSAGE =
  'The timesheet entry workflow has exactly two steps, line_manager (the department head, or a person named by the lineManagerUserId fact) then project_manager (fact_user on projectManagerUserId), each with fallbackRoles, distinctApprovers on and no rules.';

let testDb: TestDatabase;
let pool: Pool;
let admin: ApprovalsAdminService;

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  const owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  const t = await createTenantWithEntity(owner);
  const scope = { tenantId: t.tenantId, organizationId: t.organizationId };
  const founder = (
    await createStaffUser(owner, { ...scope, idpOrgId: t.idpOrgId, roleKeys: ['founder'] })
  ).userId;
  await owner.end();
  const grants = new Map<Permission, Scope>(PERMISSIONS.map((p) => [p, 'all']));
  const caller = {
    current: (): Caller => ({
      scope,
      actor: { kind: 'user' as const, id: founder, correlationId: 'test-corr' },
      principal: {
        userId: founder,
        zitadelUserId: `z-${founder}`,
        ...scope,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: t.idpOrgId,
        roles: ['founder'],
        departmentId: null,
        status: 'active',
        grants,
      } satisfies Principal,
    }),
  };
  const audit = { record: vi.fn(() => Promise.resolve(undefined)) };
  admin = new ApprovalsAdminService(drizzle({ client: pool }), audit, caller, () => new Date());
});

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
});

const withLine = (patch: Record<string, unknown>): WorkflowSpec => ({
  ...TIMESHEET_ENTRY_WORKFLOW_SPEC_V2,
  steps: [
    { ...TIMESHEET_ENTRY_WORKFLOW_SPEC_V2.steps[0]!, ...patch } as WorkflowSpec['steps'][number],
    TIMESHEET_ENTRY_WORKFLOW_SPEC_V2.steps[1]!,
  ],
});

describe('the timesheet route shape', () => {
  it('S1 accepts the timesheet route on the reporting line', async () => {
    await expect(
      admin.createWorkflow({
        key: 'timesheet_entry',
        name: 'Timesheet entry',
        spec: withLine({ reason: 'Edited reason' }),
      }),
    ).resolves.toBeDefined();
  });

  const rule = {
    id: 'x',
    when: { field: 'hours', op: 'gt', value: '40' },
    add: { id: 'm', kind: 'role', role: 'management', reason: 'x' },
    reason: 'x',
  };
  it.each([
    ['a line_manager fact other than lineManagerUserId', withLine({ fact: 'projectManagerUserId' })],
    [
      'a role line_manager step',
      {
        ...TIMESHEET_ENTRY_WORKFLOW_SPEC_V2,
        steps: [
          { id: 'line_manager', kind: 'role', role: 'management', reason: 'x' },
          TIMESHEET_ENTRY_WORKFLOW_SPEC_V2.steps[1]!,
        ],
      } as unknown as WorkflowSpec,
    ],
    [
      'a rule',
      { ...TIMESHEET_ENTRY_WORKFLOW_SPEC_V2, rules: [rule] } as unknown as WorkflowSpec,
    ],
    ['distinctApprovers off', { ...TIMESHEET_ENTRY_WORKFLOW_SPEC, distinctApprovers: false }],
  ])('S2 still refuses a timesheet route of another shape: %s', async (_name, spec) => {
    const error = await admin
      .createWorkflow({ key: 'timesheet_entry_other', name: 'Other', spec })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).message).toBe(MESSAGE);
  });
});
