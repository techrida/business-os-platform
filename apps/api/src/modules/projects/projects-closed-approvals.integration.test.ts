// Decisions that land after a project closed, and the cancellation subject finding its own request (P5-U3 review
// fixes), against a migrated database: the fixture's real ApprovalsService with ProjectBudgetSubject registered next
// to ProjectCancellationSubject, the real BudgetsService and lifecycle service, AuditService and the project triggers.
// - a budget version pending when its project is cancelled cannot be approved (409 project_closed), and can still be
//   rejected, so its request is never stuck;
// - ProjectCancellationSubject attributes each decision to the request it decided, not to the latest decided_at
//   (an app-clock value that can go backwards between API instances).
// Setup: projects.test-fixture.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  ProjectBudgetDtoSchema,
  type ProjectBudgetDraft,
  type ProjectBudgetDto,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  PROJECT_BUDGET_DOCUMENT_TYPE,
  PROJECT_BUDGET_WORKFLOW_SPEC,
} from '../access-settings/access-catalogue';
import { BudgetsService } from './budgets.service';
import { ProjectBudgetSubject } from './project-budget.subject';
import { PROJECT_CANCELLATION_DOCUMENT_TYPE } from './projects-lifecycle.service';
import {
  createProjectsFixture,
  type FixturePerson,
  type ProjectsFixture,
} from './projects.test-fixture';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let f: ProjectsFixture;
let service: BudgetsService;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  f = await createProjectsFixture({ db: drizzle({ client: appPool }), ownerPool });
  // First: the fixture's seedApprovedBaseline would otherwise make an empty project_budget workflow on first use.
  await f.publishWorkflow(
    PROJECT_BUDGET_DOCUMENT_TYPE,
    'Project budget',
    PROJECT_BUDGET_WORKFLOW_SPEC,
  );
  // One engine decides both document types, so a cancellation and a budget decision meet on the same project.
  f.approvals.registerSubject(new ProjectBudgetSubject(f.lifecycle, f.audit));
  service = new BudgetsService(f.db, f.audit, f.caller, f.approvals);
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  f.as('pm');
});

/** The HTTP status and body code a call failed with. */
async function refusal(p: Promise<unknown>): Promise<{ status: number; code: unknown }> {
  try {
    await p;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: unknown };
      return { status: error.getStatus(), code: typeof body === 'object' ? body.code : body };
    }
    throw error;
  }
  throw new Error('expected a refusal, but the call succeeded');
}

/** An NPR draft of these line amounts (labour lines). */
function nprDraft(...amounts: string[]): ProjectBudgetDraft {
  const lines = amounts.map((amount, i) => ({
    category: 'labour' as const,
    description: `Work package ${i + 1}`,
    amount,
    nprEquivalent: amount,
  }));
  const total = amounts.reduce((s, a) => s + Math.round(Number(a) * 100), 0);
  const text = `${Math.floor(total / 100)}.${String(total % 100).padStart(2, '0')}`;
  return { currency: 'NPR', lines, total: text, totalNpr: text };
}

const dto = (d: ProjectBudgetDto) => ProjectBudgetDtoSchema.parse(d);

interface RequestRow {
  id: string;
  version: number;
  status: string;
}

/** The newest approval request of a document (a budget version, or a project for its cancellations). */
async function latestRequest(documentId: string, documentType: string): Promise<RequestRow> {
  const { rows } = await ownerPool.query<RequestRow>(
    `SELECT id, version, status FROM app.approval_requests
      WHERE document_id = $1 AND document_type = $2 ORDER BY submitted_at DESC LIMIT 1`,
    [documentId, documentType],
  );
  const row = rows[0];
  if (row === undefined) throw new Error(`no ${documentType} request for ${documentId}`);
  return row;
}

async function requestStatus(requestId: string): Promise<string | undefined> {
  const { rows } = await ownerPool.query<{ status: string }>(
    'SELECT status FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  return rows[0]?.status;
}

async function budgetRow(budgetId: string) {
  const { rows } = await ownerPool.query<{
    status: string;
    approved_at: Date | null;
    superseded_by_budget_id: string | null;
  }>('SELECT status, approved_at, superseded_by_budget_id FROM app.project_budgets WHERE id = $1', [
    budgetId,
  ]);
  return rows[0];
}

async function approvedBudgetIdOf(projectId: string): Promise<string> {
  const { rows } = await ownerPool.query<{ id: string }>(
    `SELECT id FROM app.project_budgets WHERE project_id = $1 AND status = 'approved'`,
    [projectId],
  );
  const row = rows[0];
  if (row === undefined || rows.length !== 1)
    throw new Error(`no single approved budget for ${projectId}`);
  return row.id;
}

/** `person` decides an open approval request. */
async function act(
  request: RequestRow,
  action: 'approve' | 'return' | 'reject',
  person: FixturePerson = 'management',
) {
  f.as(person);
  try {
    return await f.approvals.act(
      request.id,
      {
        action,
        expectedVersion: request.version,
        ...(action === 'approve' ? {} : { comment: 'Not this time' }),
      },
      randomUUID(),
    );
  } finally {
    f.as('pm');
  }
}

/** The PM asks to cancel the project; returns the new request. */
async function requestCancel(projectId: string): Promise<RequestRow> {
  const { version } = await f.readProject(projectId);
  await f.lifecycle.requestCancellation(
    projectId,
    { expectedVersion: version, reason: 'Customer withdrew' },
    randomUUID(),
  );
  return latestRequest(projectId, PROJECT_CANCELLATION_DOCUMENT_TYPE);
}

/** The project cancelled through the real request and Management's approval. */
async function cancelProject(projectId: string): Promise<void> {
  await act(await requestCancel(projectId), 'approve');
  expect((await f.readProject(projectId)).status).toBe('cancelled');
}

/** A draft budget version submitted by the PM. */
async function submitted(budget: ProjectBudgetDto): Promise<RequestRow> {
  await service.submit(budget.id, { expectedVersion: budget.version }, randomUUID());
  return latestRequest(budget.id, PROJECT_BUDGET_DOCUMENT_TYPE);
}

describe('a budget decision after the project closed', () => {
  it('refuses to approve a revision pending when the project was cancelled, then lets it be rejected', async () => {
    const { projectId } = await f.seedProject('active');
    const inForceId = await approvedBudgetIdOf(projectId);
    const revision = dto(
      await service.create(projectId, {
        kind: 'revision',
        budget: nprDraft('1500.00'),
        reason: 'Scope grew',
      }),
    );
    const request = await submitted(revision);
    await cancelProject(projectId);

    expect(await refusal(act(request, 'approve'))).toEqual({
      status: 409,
      code: 'project_closed',
    });
    // The decision rolled back: the request is still open and nothing moved.
    expect(await requestStatus(request.id)).toBe('pending');
    expect(await budgetRow(revision.id)).toMatchObject({
      status: 'pending_approval',
      approved_at: null,
    });
    expect(await budgetRow(inForceId)).toMatchObject({
      status: 'approved',
      superseded_by_budget_id: null,
    });

    // The approver can still close the request.
    await act(await latestRequest(revision.id, PROJECT_BUDGET_DOCUMENT_TYPE), 'reject');
    expect(await requestStatus(request.id)).toBe('rejected');
    expect((await budgetRow(revision.id))?.status).toBe('rejected');
    expect((await budgetRow(inForceId))?.status).toBe('approved');
  });

  it('refuses to approve a baseline pending when the project was cancelled', async () => {
    const { projectId } = await f.seedProject('planned');
    const baseline = dto(
      await service.create(projectId, { kind: 'baseline', budget: nprDraft('800.00') }),
    );
    const request = await submitted(baseline);
    await cancelProject(projectId);

    expect(await refusal(act(request, 'approve'))).toEqual({
      status: 409,
      code: 'project_closed',
    });
    expect(await requestStatus(request.id)).toBe('pending');
    expect((await budgetRow(baseline.id))?.status).toBe('pending_approval');
    expect((await f.readProject(projectId)).baselineBudgetApprovedAt).toBeNull();
  });
});

describe('ProjectCancellationSubject finds the request it decided', () => {
  it('names each rejected request in its own audit event, even when decided_at goes backwards', async () => {
    const { projectId } = await f.seedProject('active');
    const first = await requestCancel(projectId);
    await act(first, 'reject');
    // Another API instance's clock ran ahead: the first decision looks later than the next one will be.
    await f.systemTx((tx) =>
      tx.execute(
        sql`UPDATE app.approval_requests SET decided_at = decided_at + interval '1 day' WHERE id = ${first.id}`,
      ),
    );
    const second = await requestCancel(projectId);
    expect(second.id).not.toBe(first.id);
    await act(second, 'reject');

    const { rows } = await ownerPool.query<{ request_id: string | null }>(
      `SELECT meta->>'approvalRequestId' AS request_id FROM audit.audit_events
        WHERE entity_type = 'projects' AND entity_id = $1 AND action = 'project.cancellation_rejected'
        ORDER BY id`,
      [projectId],
    );
    expect(rows.map((r) => r.request_id)).toEqual([first.id, second.id]);
    expect((await f.readProject(projectId)).status).toBe('active');
  });
});
