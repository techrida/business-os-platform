// ProjectsLifecycleService.requestCancellation and ProjectCancellationSubject against a migrated database (P5-U3 DESIGN
// P5, X1, X2): the real lifecycle service, the real ApprovalsService on the published PROJECT_CANCELLATION_WORKFLOW_SPEC
// (wired by the fixture), AuditService and the 0226 project triggers. Faked: the request context (caller), notify and
// the role directory (role -> fixture staff; the project's PM is also listed as Management so separation of duties,
// not a missing role, is what stops them approving their own request). Setup: test/projects.fixture.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ProjectDtoSchema, type ProjectDto } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { NotifyService } from '../../platform/notify/notify.service';
import { PROJECT_CANCELLATION_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import { ProjectsLifecycleService } from './projects-lifecycle.service';
import { createProjectsFixture, type ProjectsFixture } from './test/projects.fixture';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let f: ProjectsFixture;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 6 });
  f = await createProjectsFixture({ db: drizzle({ client: appPool }), ownerPool });
  (f.approverRoles.management ??= []).push(f.users.pm);
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  f.as('pm');
});

/** The HTTP status, body code and reason a call failed with. */
async function refusal(
  p: Promise<unknown>,
): Promise<{ status: number; code: unknown; reason: unknown }> {
  try {
    await p;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: unknown; reason?: unknown };
      return {
        status: error.getStatus(),
        code: typeof body === 'object' ? body.code : body,
        reason: typeof body === 'object' ? body.reason : undefined,
      };
    }
    throw error;
  }
  throw new Error('expected a refusal, but the call succeeded');
}

interface RequestRow {
  id: string;
  version: number;
  status: string;
  facts: Record<string, unknown>;
  snapshot: Record<string, unknown>;
  sod_user_ids: string[];
  requester_user_id: string;
}

async function requestsOf(projectId: string): Promise<RequestRow[]> {
  const { rows } = await ownerPool.query<RequestRow>(
    `SELECT id, version, status, facts, snapshot, sod_user_ids, requester_user_id
       FROM app.approval_requests WHERE document_type = $1 AND document_id = $2 ORDER BY submitted_at DESC`,
    [PROJECT_CANCELLATION_DOCUMENT_TYPE, projectId],
  );
  return rows;
}

async function requestOf(projectId: string): Promise<RequestRow> {
  const row = (await requestsOf(projectId))[0];
  if (row === undefined) throw new Error(`no cancellation request for ${projectId}`);
  return row;
}

async function auditOf(projectId: string): Promise<{ action: string; meta: unknown }[]> {
  const { rows } = await ownerPool.query<{ action: string; meta: unknown }>(
    'SELECT action, meta FROM audit.audit_events WHERE entity_id = $1 ORDER BY occurred_at, id',
    [projectId],
  );
  return rows;
}

const version = async (projectId: string) => (await f.readProject(projectId)).version;

/** The PM asks to cancel the project. */
async function requestCancel(projectId: string, key = randomUUID(), reason = 'Customer withdrew') {
  return f.lifecycle.requestCancellation(
    projectId,
    { expectedVersion: await version(projectId), reason },
    key,
  );
}

/** `person` decides the project's open cancellation request. */
async function decide(
  projectId: string,
  action: 'approve' | 'return' | 'reject',
  person: Parameters<ProjectsFixture['as']>[0] = 'management',
) {
  const request = await requestOf(projectId);
  // The PM approves with Management's grants (approvals.requests.act), so only SoD can stop them.
  if (person === 'pm') f.asUser(f.users.pm, 'management');
  else f.as(person);
  try {
    return await f.approvals.act(
      request.id,
      {
        action,
        expectedVersion: request.version,
        ...(action === 'approve' ? {} : { comment: 'Keep going with the project' }),
      },
      randomUUID(),
    );
  } finally {
    f.as('pm');
  }
}

describe('P5 requestCancellation', () => {
  it('submits a pending project_cancellation request routed to Management, project unchanged', async () => {
    const { projectId } = await f.seedProject('active');
    const before = await f.readProject(projectId);
    const project: ProjectDto = ProjectDtoSchema.parse(await requestCancel(projectId));
    expect({ status: project.status, version: project.version }).toEqual({
      status: 'active',
      version: before.version,
    });

    const request = await requestOf(projectId);
    expect(request.status).toBe('pending');
    expect(request.facts).toEqual({ projectId, requesterIsFounder: false });
    expect(request.snapshot).toEqual({
      projectId,
      code: before.code,
      reason: 'Customer withdrew',
    });
    expect(request.requester_user_id).toBe(f.users.pm);
    expect(request.sod_user_ids).toEqual([f.users.pm]);
    const { rows: steps } = await ownerPool.query<{ role_key: string }>(
      'SELECT role_key FROM app.approval_steps WHERE request_id = $1 ORDER BY seq',
      [request.id],
    );
    expect(steps.map((s) => s.role_key)).toEqual(['management']);

    const audited = (await auditOf(projectId)).find(
      (a) => a.action === 'project.cancellation_requested',
    );
    expect(audited?.meta).toMatchObject({
      reason: 'Customer withdrew',
      approvalRequestId: request.id,
    });
  });

  it('the requester cannot approve their own request (SoD), even listed as Management', async () => {
    const { projectId } = await f.seedProject('active');
    await requestCancel(projectId);
    const tried = await refusal(decide(projectId, 'approve', 'pm'));
    expect(tried.status).toBe(403);
    expect(['out_of_scope', 'separation_of_duties']).toContain(tried.reason);
    expect((await requestOf(projectId)).status).toBe('pending');
    expect((await f.readProject(projectId)).status).toBe('active');
  });

  it('control: the same PM, not the requester, may approve (so the refusal above is SoD)', async () => {
    const { projectId } = await f.seedProject('active', { pm: 'otherPm' });
    f.as('otherPm');
    await requestCancel(projectId);
    expect((await requestOf(projectId)).sod_user_ids).toEqual([f.users.otherPm]);
    await decide(projectId, 'approve', 'pm');
    expect((await f.readProject(projectId)).status).toBe('cancelled');
  });

  it('X2: while the request is pending every other move is refused 409 cancellation_pending', async () => {
    const { projectId } = await f.seedProject('active');
    await requestCancel(projectId);
    const v = await version(projectId);
    for (const call of [
      () => f.lifecycle.hold(projectId, { expectedVersion: v, reason: 'Site closed' }),
      () => f.lifecycle.moveToUat(projectId, { expectedVersion: v }),
      () => f.lifecycle.awaitCustomer(projectId, { expectedVersion: v, reason: 'Waiting' }),
      () =>
        f.lifecycle.requestCancellation(
          projectId,
          { expectedVersion: v, reason: 'Again' },
          randomUUID(),
        ),
    ]) {
      expect(await refusal(call())).toMatchObject({ status: 409, code: 'cancellation_pending' });
    }
    expect((await f.readProject(projectId)).status).toBe('active');
    expect(await requestsOf(projectId)).toHaveLength(1);
  });

  it('routes cancellation to the Founder when the entity has no Management approver', async () => {
    const { projectId } = await f.seedProject('active');
    const saved = f.approverRoles.management ?? [];
    f.approverRoles.management = [];
    try {
      await requestCancel(projectId);
      expect((await requestOf(projectId)).status).toBe('pending');
      await decide(projectId, 'approve', 'founder');
      expect((await f.readProject(projectId)).status).toBe('cancelled');
    } finally {
      f.approverRoles.management = saved;
    }
  });

  it('approval cancels the project with the request id and the reason', async () => {
    const { projectId } = await f.seedProject('active');
    await requestCancel(projectId, randomUUID(), 'Budget withdrawn');
    const request = await requestOf(projectId);
    await decide(projectId, 'approve');
    const row = await f.readProject(projectId);
    expect({
      status: row.status,
      cancelReason: row.cancelReason,
      cancelApprovalRequestId: row.cancelApprovalRequestId,
      cancelled: row.cancelledAt !== null,
    }).toEqual({
      status: 'cancelled',
      cancelReason: 'Budget withdrawn',
      cancelApprovalRequestId: request.id,
      cancelled: true,
    });
    expect((await requestOf(projectId)).status).toBe('approved');
    expect((await auditOf(projectId)).map((a) => a.action)).toContain('project.cancelled');
  });

  it('X1: approval of an On Hold project clears held_at and hold_reason', async () => {
    const { projectId } = await f.seedProject('on_hold');
    expect((await f.readProject(projectId)).holdReason).not.toBeNull();
    await requestCancel(projectId);
    await decide(projectId, 'approve');
    const row = await f.readProject(projectId);
    expect({ status: row.status, heldAt: row.heldAt, holdReason: row.holdReason }).toEqual({
      status: 'cancelled',
      heldAt: null,
      holdReason: null,
    });
  });

  it.each(['completed', 'uat'] as const)(
    'refuses a request on a %s project (409 invalid_transition), no request made',
    async (status) => {
      const { projectId } = await f.seedProject(status);
      expect(await refusal(requestCancel(projectId))).toMatchObject({
        status: 409,
        code: 'invalid_transition',
      });
      expect(await requestsOf(projectId)).toHaveLength(0);
    },
  );

  it('rejected leaves the project as it was, and its work moves again', async () => {
    const { projectId } = await f.seedProject('active');
    const before = await f.readProject(projectId);
    await requestCancel(projectId);
    await decide(projectId, 'reject');
    const after = await f.readProject(projectId);
    expect({
      status: after.status,
      version: after.version,
      cancelledAt: after.cancelledAt,
      cancelReason: after.cancelReason,
    }).toEqual({
      status: 'active',
      version: before.version,
      cancelledAt: null,
      cancelReason: null,
    });
    expect((await auditOf(projectId)).map((a) => a.action)).toContain(
      'project.cancellation_rejected',
    );
    const held = await f.lifecycle.hold(projectId, {
      expectedVersion: after.version,
      reason: 'Site closed',
    });
    expect(held.status).toBe('on_hold');
  });

  it('a replay of the same key answers the same project and makes no second request', async () => {
    const { projectId } = await f.seedProject('planned');
    const key = randomUUID();
    const body = { expectedVersion: await version(projectId), reason: 'Customer withdrew' };
    const first = await f.lifecycle.requestCancellation(projectId, body, key);
    const again = await f.lifecycle.requestCancellation(projectId, body, key);
    expect(again).toEqual(first);
    expect(await requestsOf(projectId)).toHaveLength(1);
    expect(
      (await auditOf(projectId)).filter((a) => a.action === 'project.cancellation_requested'),
    ).toHaveLength(1);
  });

  it('answers 503 when the approvals engine is not wired', async () => {
    const { projectId } = await f.seedProject('active');
    const bare = new ProjectsLifecycleService(
      f.db,
      f.audit,
      f.numbering,
      f.caller,
      f.notify as unknown as NotifyService,
    );
    const answer = await refusal(
      bare.requestCancellation(projectId, { expectedVersion: 1, reason: 'x' }, randomUUID()),
    );
    expect(answer.status).toBe(503);
    expect(await requestsOf(projectId)).toHaveLength(0);
  });
});
