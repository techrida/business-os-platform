import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { pmStates, pmWorkItemAssignees, pmWorkItems, projectTeamMembers, scoped } from '@bos/db';
import { asc, eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { createProjectsFixture, type ProjectsFixture } from '../../projects/test/projects.fixture';
import { createLeaveHarness, type LeaveHarness } from '../requests/test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: LeaveHarness;
let ownerPool: Pool;
let projectFixture: ProjectsFixture;
let projectId = '';
let workItemId = '';

beforeAll(async () => {
  h = await createLeaveHarness();
  ownerPool = new Pool({ connectionString: h.testDb.ownerUrl, max: 2 });
  projectFixture = await createProjectsFixture(
    { db: h.db, ownerPool },
    { ...h.scope, idpOrgId: h.principal.idpOrgId },
  );
  const project = await projectFixture.seedProject('active');
  projectId = project.projectId;
  workItemId = randomUUID();
  await withTx(h.db, h.scope, systemActor('h13-test'), async (tx) => {
    await tx.insert(projectTeamMembers).values({
      ...h.scope,
      projectId,
      userId: h.userId,
      projectRole: 'Engineer',
    });
    const [state] = await tx
      .select({ id: pmStates.id })
      .from(pmStates)
      .where(scoped(h.scope).where(pmStates, eq(pmStates.projectId, projectId)))
      .orderBy(asc(pmStates.sequence))
      .limit(1);
    if (state === undefined) throw new Error('active project has no PM state');
    await tx.insert(pmWorkItems).values({
      ...h.scope,
      id: workItemId,
      projectId,
      sequenceId: 1,
      name: 'Commission pump',
      stateId: state.id,
      targetDate: '2026-12-15',
    });
    await tx.insert(pmWorkItemAssignees).values({
      ...h.scope,
      projectId,
      workItemId,
      userId: h.userId,
    });
  });
});

afterAll(async () => {
  await ownerPool?.end();
  await h?.done();
});

describe('leave conflicts on submit (H13)', () => {
  it('W6 submit stores the conflicts and never refuses; the preview lists them', async () => {
    const input = {
      leaveTypeId: h.typeId,
      startDate: '2026-12-14',
      endDate: '2026-12-15',
      startPart: 'full' as const,
      endPart: 'full' as const,
    };
    const expectedConflict = {
      kind: 'work_item_due' as const,
      projectId,
      projectName: 'Website rebuild',
      date: '2026-12-15',
      detail: 'Commission pump is due on 2026-12-15',
    };

    const preview = await h.service.preview(input);
    expect(preview.conflicts).toEqual([expectedConflict]);
    expect(preview.blockers).not.toContain('work_item_due');

    vi.spyOn(h.approvals, 'submit').mockResolvedValue({
      status: 'submitted',
      requestId: null,
    } as never);
    const draft = await h.service.create(input);
    const submitted = await h.service.submit(
      draft.id,
      { expectedVersion: draft.version },
      'h13-submit',
    );
    expect(submitted.status).toBe('submitted');
    expect(submitted.conflicts).toEqual(preview.conflicts);

    const { rows: requestRows } = await ownerPool.query<{
      status: string;
      conflict_snapshot: unknown;
    }>(
      'SELECT status, conflict_snapshot FROM app.leave_requests WHERE tenant_id = $1 AND organization_id = $2 AND id = $3',
      [h.scope.tenantId, h.scope.organizationId, draft.id],
    );
    expect(requestRows).toEqual([{ status: 'submitted', conflict_snapshot: preview.conflicts }]);

    const { rows: auditRows } = await ownerPool.query<{
      action: string;
      after: Record<string, unknown> | null;
    }>(
      `SELECT action, after FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'leave_requests' AND entity_id = $2
        ORDER BY occurred_at, id`,
      [h.scope.tenantId, draft.id],
    );
    const updates = auditRows.filter((row) => row.action === 'leave_requests.update');
    expect(updates).toHaveLength(1);
    expect(updates[0]?.after?.conflict_snapshot).toEqual(preview.conflicts);
  });
});
