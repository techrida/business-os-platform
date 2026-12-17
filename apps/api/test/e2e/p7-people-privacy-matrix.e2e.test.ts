import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AttendanceCorrectionSnapshotSchema,
  DEFAULT_ROLE_PERMISSIONS,
  ExpenseApprovalSnapshotSchema,
  LeaveApprovalSnapshotSchema,
  PEOPLE_AUDIT_RECORD_TYPES,
  PeriodReopenSnapshotSchema,
  TravelAdvanceApprovalSnapshotSchema,
} from '@bos/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { PEOPLE_AUDIT_RULES } from '../../src/platform/audit/people-redaction';
import { systemActor, withTx } from '../../src/platform/db/tx';
import { startApp, type TestApp } from './support/app';
import { PRIVACY_VIEWERS, PRIVACY_VIEWER_ROLES } from '../../src/test/people-privacy-matrix';
import { startWorker, type TestWorker } from './support/worker';
import { WHO_SEES_WHAT } from './support/people-privacy-table';
import {
  buildPeoplePrivacyWorld,
  PEOPLE_PRIVACY_AUDIT_TYPES,
  seedPeoplePrivacyUsers,
  type PeoplePrivacyWorld,
  type SeededPeoplePrivacyUsers,
} from './support/people-privacy-world';

const e2e = inject('e2e');
vi.setConfig({ hookTimeout: 300_000, testTimeout: 300_000 });

let t: TestApp;
let worker: TestWorker;
let clamd: FakeClamd;
let seeded: SeededPeoplePrivacyUsers;
let world: PeoplePrivacyWorld;
let filesRoot = '';

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-people-privacy-'));
  seeded = await seedPeoplePrivacyUsers(e2e);
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-people-privacy.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-p7-people-privacy-docs-link-secret-0123456789',
    WORKSPACE_PUBLIC_URL: 'http://app.e2e.test',
  });
  t = await startApp();
  world = await buildPeoplePrivacyWorld(t, seeded);
  worker = await startWorker();
}, 300_000);

afterAll(async () => {
  await worker?.close();
  await t?.close();
  await clamd?.close();
  await world?.close();
  if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
}, 300_000);

describe('H27 X1 Who sees what', () => {
  it.each(
    WHO_SEES_WHAT.flatMap((row) =>
      Object.entries(row.expect).map(([viewer, expected]) => ({ row, viewer, expected })),
    ),
  )('$row.data for $viewer', async ({ row, viewer, expected }) => {
    const actual = await row.probe(world, viewer as keyof typeof row.expect);
    expect(actual, `${row.data} / ${viewer}`).toBe(expected);
  });
});

describe('H27 X2 audit visibility and redaction', () => {
  it('keeps People events out of an audit-only account view', async () => {
    await withTx(
      world.db,
      world.scope,
      {
        kind: 'user',
        id: world.userIds.founder,
        correlationId: `e2e-privacy-audit-${randomUUID()}`,
      },
      async (tx) => {
        for (const type of PEOPLE_PRIVACY_AUDIT_TYPES) {
          await tx.execute(sql`SELECT audit.record(
          'test.privacy', ${type}, ${randomUUID()},
          '{"private":"before"}'::jsonb, '{"private":"after"}'::jsonb, NULL
        )`);
        }
      },
    );
    const response = await world.get('auditor', '/v1/audit?order=desc&limit=500');
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const visiblePeopleTypes = response.body.items
      .map((item: { entityType?: string }) => item.entityType)
      .filter(
        (type: string) =>
          PEOPLE_AUDIT_RECORD_TYPES.some((allowed) => allowed === type) &&
          !rowTestedAuditTypes.has(type),
      );
    expect(visiblePeopleTypes).toEqual([]);
  });

  it('does not return before/after payloads for People rows hidden from each audit reader', async () => {
    const readers = PRIVACY_VIEWERS.filter(
      (viewer) =>
        DEFAULT_ROLE_PERMISSIONS[PRIVACY_VIEWER_ROLES[viewer]]['audit.read'] !== undefined,
    );
    for (const row of WHO_SEES_WHAT) {
      for (const viewer of readers) {
        if (row.expect[viewer] !== 'hidden') continue;
        for (const entityType of row.auditTypes) {
          if (rowTestedAuditTypes.has(entityType)) continue;
          const response = await world.get(
            viewer,
            `/v1/audit?entityType=${encodeURIComponent(entityType)}&order=desc&limit=50`,
          );
          expect(response.status, `${viewer} ${entityType}: ${JSON.stringify(response.body)}`).toBe(
            200,
          );
          for (const item of response.body.items as Array<Record<string, unknown>>) {
            expect(item.before === undefined || item.before === null).toBe(true);
            expect(item.after === undefined || item.after === null).toBe(true);
          }
        }
      }
    }
    expect(PEOPLE_AUDIT_RULES.size).toBeGreaterThan(0);
  });
});

describe('H27 X3 approval snapshots exclude private fields', () => {
  it('validates the live leave approval snapshot and contract snapshots', async () => {
    const approval = await world.get(
      'founder',
      `/v1/approvals/requests/${world.ids.approvalRequestId}`,
    );
    expect(approval.status, JSON.stringify(approval.body)).toBe(200);
    const snapshot = approval.body.snapshot as Record<string, unknown>;
    expect(snapshot).not.toHaveProperty('reason');
    expect(Object.keys(snapshot).some((key) => key.toLowerCase().includes('type'))).toBe(false);
    expect(LeaveApprovalSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expectNoSnapshotFields(LeaveApprovalSnapshotSchema, [
      'leaveTypeId',
      'leaveTypeName',
      'leaveType',
      'reason',
      'evidenceDocumentId',
      'sensitive',
    ]);
    expectNoSnapshotFields(AttendanceCorrectionSnapshotSchema, [
      'latitude',
      'longitude',
      'photoDocumentId',
      'reason',
    ]);
    expectNoSnapshotFields(ExpenseApprovalSnapshotSchema, [
      'receiptDocumentId',
      'bankAccountId',
      'accountNumber',
    ]);
    expectNoSnapshotFields(TravelAdvanceApprovalSnapshotSchema, [
      'receiptDocumentId',
      'bankAccountId',
      'accountNumber',
    ]);
    expectNoSnapshotFields(PeriodReopenSnapshotSchema, ['employeeName', 'employeeId']);
  });
});

const rowTestedAuditTypes = new Set(
  [...PEOPLE_AUDIT_RULES.entries()]
    .filter(([, rule]) => rule.rowTest !== undefined || rule.salaryTest !== undefined)
    .map(([entityType]) => entityType),
);

function expectNoSnapshotFields(
  schema: { shape: Record<string, unknown> },
  forbidden: readonly string[],
): void {
  const fields = Object.keys(schema.shape);
  for (const key of forbidden) expect(fields).not.toContain(key);
}
