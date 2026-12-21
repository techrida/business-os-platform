// Integration test of the employee document expiry notice (P7 unit H07, tests N1 and N2) with the 12 December 2026
// security corrections, and the controls that keep the notice to actual readers. Real: migrations, row-level
// security, the H07 test world (kernel, owner policy and live-grant access), the real EmployeeDocumentTypesService,
// a real NotifyService (bell and outbox, with the production template and its link validator), PeopleDailyService
// and the ops.people_job_runs bookkeeping. Faked: nothing but the outbox queue (never touched here) and a
// UserDirectory that resolves the email address from the real app.users row.
// Needs Docker. Run:
// pnpm --filter @bos/api exec vitest run src/modules/employee-documents/employee-documents.daily.integration.test.ts
import 'reflect-metadata';

import { employeeDocuments, employees, rolePermissions, scoped, userRoles } from '@bos/db';
import type { Queue } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { can } from '../../platform/authz/can';
import { UserDirectory } from '../../platform/authz/user-directory';
import type { CoreConfig } from '../../platform/config/config';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { PeopleDailyService, type PeopleDailyStep } from '../employees/people-daily.service';
import { employeeResource } from '../employees/employees.rules';
import { EmployeeDocumentTypesService } from './employee-document-types.service';
import { employeeDocumentExpiryStep } from './employee-documents.daily';
import {
  addEmployeeDocument,
  addEmployeeRow,
  addStaffUser,
  closeEmployeeDocumentsWorld,
  createEmployeeDocumentsWorld,
  deactivateUser,
  removeMembership,
  type EmployeeDocumentFixture,
  type EmployeeDocumentsWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: EmployeeDocumentsWorld;
let ownerPool: Pool;
let notify: NotifyService;
let types: EmployeeDocumentTypesService;

/** The users the step resolves its recipients from, as the database holds them now. */
class DbDirectory extends UserDirectory {
  constructor(private readonly db: Db) {
    super();
  }
  resolve(): never {
    throw new Error('not used');
  }
  /** Never used: the step notifies the actual readers individually, never a role fanout. */
  userIdsWithRole(): Promise<string[]> {
    throw new Error('not used');
  }
  async emailOf(userId: string, q?: Db | DbTransaction): Promise<string | null> {
    const result = await (q ?? this.db).execute<{ email: string | null }>(
      sql`SELECT email FROM app.users WHERE id = ${userId} AND status = 'active'`,
    );
    return result.rows[0]?.email ?? null;
  }
}

beforeAll(async () => {
  world = await createEmployeeDocumentsWorld(drizzle);
  ownerPool = new Pool({ connectionString: world.testDb.ownerUrl, max: 2 });
  notify = new NotifyService(
    world.db,
    {
      WORKSPACE_PUBLIC_URL: 'https://workspace.example.test',
      PORTAL_PUBLIC_URL: 'https://portal.example.test',
    } as CoreConfig,
    new DbDirectory(world.db),
    {} as Queue,
  );
  types = new EmployeeDocumentTypesService(world.db);
});

afterAll(async () => {
  await ownerPool?.end();
  await closeEmployeeDocumentsWorld(world);
});

/** Calendar arithmetic on the plain date strings the step takes; UTC, so no timezone drift. */
function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const noticeKey = (doc: EmployeeDocumentFixture, expiresOn: string): string =>
  `people.document.expiring:${doc.id}:${expiresOn}`;

/** A fresh registry with the expiry step and one other step, as a People unit would register them. */
function newDaily(): { daily: PeopleDailyService; step: PeopleDailyStep; calls: string[] } {
  const calls: string[] = [];
  const other: PeopleDailyStep = {
    key: 'test.other',
    order: 10,
    run: () => {
      calls.push('test.other');
      return Promise.resolve(7);
    },
  };
  const step = employeeDocumentExpiryStep(types, notify, world.access);
  const daily = new PeopleDailyService();
  daily.registerStep(other);
  daily.registerStep(step);
  return { daily, step, calls };
}

/** The people.daily transaction the worker opens around the registry (`PeopleDailyProcessor.tick`). */
const runDaily = <T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(world.db, world.scope, systemActor('people.daily'), (tx) => fn(tx));

/** The finished run rows of an entity for a day, read as the schema owner. */
async function runRows(
  day: string,
): Promise<{ finished_at: Date | null; detail: Record<string, number> }[]> {
  const { rows } = await ownerPool.query<{
    finished_at: Date | null;
    detail: Record<string, number>;
  }>(
    `SELECT finished_at, detail FROM ops.people_job_runs
      WHERE tenant_id = $1 AND organization_id = $2 AND job = 'people.daily' AND run_date = $3`,
    [world.scope.tenantId, world.scope.organizationId, day],
  );
  return rows;
}

interface NoticeRow {
  user_id: string;
  title: string;
  body: string;
  link: string;
  dedupe_key: string;
}

/** The bell rows of one document, read as the schema owner so a committed write is what shows. */
async function noticesOf(doc: EmployeeDocumentFixture): Promise<NoticeRow[]> {
  const { rows } = await ownerPool.query<NoticeRow>(
    `SELECT user_id, title, body, link, dedupe_key FROM app.notifications
      WHERE tenant_id = $1 AND dedupe_key LIKE $2
      ORDER BY dedupe_key, user_id`,
    [world.scope.tenantId, `people.document.expiring:${doc.id}:%`],
  );
  return rows;
}

interface OutboxRow {
  to_user_id: string | null;
  to_email: string;
  subject: string;
  body_text: string;
  body_html: string;
  dedupe_key: string;
}

/** The committed emails of one document, already rendered by the production template. */
async function outboxOf(doc: EmployeeDocumentFixture): Promise<OutboxRow[]> {
  const { rows } = await ownerPool.query<OutboxRow>(
    `SELECT to_user_id, to_email, subject, body_text, body_html, dedupe_key FROM app.outbox
      WHERE tenant_id = $1 AND dedupe_key LIKE $2
      ORDER BY dedupe_key, to_user_id`,
    [world.scope.tenantId, `people.document.expiring:${doc.id}:%`],
  );
  return rows;
}

async function notifiedUsers(doc: EmployeeDocumentFixture): Promise<string[]> {
  return (await noticesOf(doc)).map((row) => row.user_id).sort();
}

/** The expiry mark of one row, as stored. */
async function expiryOf(doc: EmployeeDocumentFixture): Promise<Date | null> {
  const { rows } = await ownerPool.query<{ expiry_notified_at: Date | null }>(
    `SELECT expiry_notified_at FROM app.employee_documents WHERE id = $1`,
    [doc.id],
  );
  return rows[0]!.expiry_notified_at;
}

/** Sets the dates the harness does not take; `expiryNotifiedAt: null` mirrors the update service. */
async function setDates(
  doc: EmployeeDocumentFixture,
  dates: { issuedOn?: string | null; expiresOn?: string | null; expiryNotifiedAt?: Date | null },
): Promise<void> {
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx
      .update(employeeDocuments)
      .set(dates)
      .where(scoped(world.scope).where(employeeDocuments, eq(employeeDocuments.id, doc.id)));
  });
}

/**
 * The users the step should tell about one document, from the live readers in this shared world.
 * Earlier cases add grants; the notice follows whoever holds them now.
 */
async function expectedRecipients(
  visibility: 'shared_with_employee' | 'hr_only',
  subjectUserId: string | null,
): Promise<string[]> {
  const readers = await withTx(world.db, world.scope, systemActor('test'), (tx) =>
    world.access.readers(tx, world.scope),
  );
  const ref = employeeResource({
    tenantId: world.scope.tenantId,
    organizationId: world.scope.organizationId,
    userId: subjectUserId,
  });
  const subject = subjectUserId?.toLowerCase() ?? null;
  const ids: string[] = [];
  for (const reader of readers) {
    if (subject !== null && reader.userId.toLowerCase() === subject) continue;
    if (!can(reader, 'employee.document.write', ref).allowed) continue;
    if (!can(reader, 'employee.document.read', ref).allowed) continue;
    if (
      visibility === 'hr_only' &&
      !can(reader, 'employee.document.restricted.read', ref).allowed
    ) {
      continue;
    }
    ids.push(reader.userId);
  }
  if (visibility === 'shared_with_employee' && subject !== null) {
    const self = readers.find((reader) => reader.userId.toLowerCase() === subject);
    if (self !== undefined && can(self, 'employee.document.read', ref).allowed) {
      ids.push(self.userId);
    }
  }
  return ids.sort();
}

/** An exited employee: the daily step must skip their documents. */
async function markExited(employeeId: string): Promise<void> {
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx
      .update(employees)
      .set({ status: 'exited', exitDate: '2026-11-30', exitReason: 'resigned' })
      .where(eq(employees.id, employeeId));
  });
}

describe('employee document expiry notice', () => {
  it('N1: tells HR and the employee 30 days before a shared document expires, once', async () => {
    const day = '2026-12-05';
    const dueToday = await addEmployeeDocument(world);
    const soon = await addEmployeeDocument(world);
    const edge = await addEmployeeDocument(world);
    // Inclusive window: today and exactly 30 days out are due, so both boundaries fire.
    await setDates(dueToday, { expiresOn: day });
    await setDates(soon, { expiresOn: addDays(day, 20) });
    await setDates(edge, { expiresOn: addDays(day, 30) });

    const { daily, step, calls } = newDaily();
    await runDaily((tx) => daily.runFor(tx, world.scope, day));

    // One production run: both steps ran, in the same transaction, and the run row committed as finished.
    expect(calls).toEqual(['test.other']);
    const runs = await runRows(day);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.finished_at).not.toBeNull();
    expect(runs[0]!.detail).toEqual({
      'test.other': 7,
      'employee_documents.expiry_notice': 3,
    });

    for (const doc of [dueToday, soon, edge]) {
      expect(await notifiedUsers(doc)).toEqual(
        [world.users.hrUserId, world.users.selfUserId].sort(),
      );
      expect(await expiryOf(doc)).not.toBeNull();
    }

    const hrNotice = (await noticesOf(soon)).find((row) => row.user_id === world.users.hrUserId)!;
    expect(hrNotice.title).toBe('Document expiring');
    expect(hrNotice.body).toBe(`Anita Break's Contract expires on ${addDays(day, 20)}.`);
    expect(hrNotice.link).toBe(`/people/${world.employees.selfEmployeeId}?tab=documents`);
    expect(hrNotice.dedupe_key).toBe(noticeKey(soon, addDays(day, 20)));

    const selfNotice = (await noticesOf(soon)).find(
      (row) => row.user_id === world.users.selfUserId,
    )!;
    expect(selfNotice.title).toBe('Your document is expiring');
    expect(selfNotice.link).toBe('/me/documents');
    expect(selfNotice.dedupe_key).toBe(`${noticeKey(soon, addDays(day, 20))}:self`);

    // The email carries the employee's name and a validator-safe path only: no type, no file name.
    const emails = await outboxOf(soon);
    expect(emails).toHaveLength(2);
    for (const email of emails) {
      expect(email.subject).toBe('Document expiring: Anita Break');
      expect(email.body_text).toContain('A document on the record of Anita Break expires soon.');
      expect(email.body_text).not.toContain('Contract');
      expect(email.body_text).not.toContain('contract.pdf');
    }
    const hrEmail = emails.find((email) => email.to_user_id === world.users.hrUserId)!;
    expect(hrEmail.to_email).toContain('@example.test');
    expect(hrEmail.body_text).toContain(
      `https://workspace.example.test/people/${world.employees.selfEmployeeId}`,
    );
    const selfEmail = emails.find((email) => email.to_user_id === world.users.selfUserId)!;
    expect(selfEmail.body_text).toContain('https://workspace.example.test/me/documents');

    // A second run of the same day runs nothing (the run row already exists)...
    await runDaily((tx) => daily.runFor(tx, world.scope, day));
    expect(await runRows(day)).toHaveLength(1);
    expect(await noticesOf(soon)).toHaveLength(2);
    // ...and the step itself answers 0 once the rows are marked, so a retried day sends nothing twice.
    expect(await runDaily((tx) => step.run(tx, world.scope, day))).toBe(0);
    expect(await noticesOf(soon)).toHaveLength(2);
  });

  it('N2: an HR-only document notifies HR only; far and past dates are skipped', async () => {
    const day = '2026-12-20';
    const hrOnly = await addEmployeeDocument(world, {
      visibility: 'hr_only',
      docTypeId: world.types.medical,
      filename: 'medical.pdf',
    });
    await setDates(hrOnly, { expiresOn: addDays(day, 10) });
    const far = await addEmployeeDocument(world);
    await setDates(far, { expiresOn: addDays(day, 31) });
    const past = await addEmployeeDocument(world);
    await setDates(past, { expiresOn: addDays(day, -1) });
    const leaver = await addEmployeeRow(world, { userId: null, legalName: 'Sita Karki' });
    await markExited(leaver);
    const leaverDoc = await addEmployeeDocument(world, {
      employeeId: leaver,
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });
    await setDates(leaverDoc, { expiresOn: addDays(day, 5) });

    const { daily } = newDaily();
    await runDaily((tx) => daily.runFor(tx, world.scope, day));

    expect((await runRows(day))[0]!.detail['employee_documents.expiry_notice']).toBe(1);
    // One notice, to HR: an employee never learns of an HR-only file, not even that it expires.
    expect(await notifiedUsers(hrOnly)).toEqual([world.users.hrUserId]);
    expect((await outboxOf(hrOnly))[0]!.body_text).not.toContain('Medical certificate');
    expect((await outboxOf(hrOnly))[0]!.body_text).not.toContain('medical.pdf');

    for (const skipped of [far, past, leaverDoc]) {
      expect(await noticesOf(skipped)).toHaveLength(0);
      expect(await expiryOf(skipped)).toBeNull();
    }
  });

  it('N3: only actual readers holding both the write and read grants hear about it', async () => {
    const day = '2027-02-01';
    // Carrier roles for the controls: one writes without reading, one reads without writing, two write together.
    await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      await tx.insert(rolePermissions).values([
        {
          tenantId: world.scope.tenantId,
          roleKey: 'pmo',
          permission: 'employee.document.write',
          scope: 'all',
        },
        {
          tenantId: world.scope.tenantId,
          roleKey: 'pmo',
          permission: 'employee.document.read',
          scope: 'all',
        },
        {
          tenantId: world.scope.tenantId,
          roleKey: 'procurement',
          permission: 'employee.document.read',
          scope: 'all',
        },
        {
          tenantId: world.scope.tenantId,
          roleKey: 'accountant',
          permission: 'employee.document.write',
          scope: 'all',
        },
      ]);
    });
    // Every grant but the restricted read, so an HR-only file stays out of reach.
    const writerNoRestricted = await addStaffUser(world, ['pmo']);
    const readOnly = await addStaffUser(world, ['procurement']);
    const writeOnly = await addStaffUser(world, ['accountant']);
    const bothRoles = await addStaffUser(world, ['procurement', 'accountant']);
    const lostMembership = await addStaffUser(world, ['hr']);
    await removeMembership(world, lostMembership);
    const deactivated = await addStaffUser(world, ['hr']);
    await deactivateUser(world, deactivated);

    const shared = await addEmployeeDocument(world);
    await setDates(shared, { expiresOn: addDays(day, 5) });
    const hrOnly = await addEmployeeDocument(world, {
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });
    await setDates(hrOnly, { expiresOn: addDays(day, 5) });

    const { daily } = newDaily();
    await runDaily((tx) => daily.runFor(tx, world.scope, day));

    expect(await notifiedUsers(shared)).toEqual(
      [world.users.hrUserId, writerNoRestricted, bothRoles, world.users.selfUserId].sort(),
    );
    // HR only: the writer and the combined-role user lack the restricted read, so they are not told.
    expect(await notifiedUsers(hrOnly)).toEqual([world.users.hrUserId]);
    for (const doc of [shared, hrOnly]) {
      const users = await notifiedUsers(doc);
      expect(users).not.toContain(readOnly);
      expect(users).not.toContain(writeOnly);
      expect(users).not.toContain(lostMembership);
      expect(users).not.toContain(deactivated);
    }
  });

  it('N4: the subject gets no HR-only notice even while holding the HR role', async () => {
    const day = '2027-03-01';
    // Bikash's login is the HR role's holder as well as the subject of these documents.
    await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      await tx.insert(userRoles).values({
        tenantId: world.scope.tenantId,
        userId: world.users.otherUserId,
        roleKey: 'hr',
      });
    });
    const hrOnly = await addEmployeeDocument(world, {
      employeeId: world.employees.otherEmployeeId,
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });
    await setDates(hrOnly, { expiresOn: addDays(day, 3) });
    const shared = await addEmployeeDocument(world, {
      employeeId: world.employees.otherEmployeeId,
    });
    await setDates(shared, { expiresOn: addDays(day, 4) });

    const { daily } = newDaily();
    await runDaily((tx) => daily.runFor(tx, world.scope, day));

    // HR-only: HR hears, the subject does not, even while holding the HR role. (HR-capable users created by the
    // previous control are told too; the subject is what this test is about.)
    const hrOnlyUsers = await notifiedUsers(hrOnly);
    expect(hrOnlyUsers).toContain(world.users.hrUserId);
    expect(hrOnlyUsers).not.toContain(world.users.otherUserId);
    // The shared file reaches the subject once, through their own record, never as an HR recipient.
    const sharedUsers = await notifiedUsers(shared);
    expect(sharedUsers).toContain(world.users.hrUserId);
    expect(sharedUsers).toContain(world.users.otherUserId);
    const subjectRows = (await noticesOf(shared)).filter(
      (row) => row.user_id === world.users.otherUserId,
    );
    expect(subjectRows).toHaveLength(1);
    expect(subjectRows[0]!.link).toBe('/me/documents');
    expect(subjectRows[0]!.dedupe_key).toBe(`${noticeKey(shared, addDays(day, 4))}:self`);
  });

  it('N5: a changed expiry date earns a new notice', async () => {
    const day = '2027-04-01';
    const doc = await addEmployeeDocument(world);
    await setDates(doc, { expiresOn: day });

    const expected = await expectedRecipients('shared_with_employee', world.users.selfUserId);
    expect(expected).toEqual(
      expect.arrayContaining([world.users.hrUserId, world.users.selfUserId]),
    );

    const { daily } = newDaily();
    await runDaily((tx) => daily.runFor(tx, world.scope, day));
    expect(await notifiedUsers(doc)).toEqual(expected);

    // What the update service does when the date changes: the new date clears the mark.
    const newDate = addDays(day, 10);
    await setDates(doc, { expiresOn: newDate, expiryNotifiedAt: null });
    await runDaily((tx) => daily.runFor(tx, world.scope, addDays(day, 1)));

    const rows = await noticesOf(doc);
    expect(rows.map((row) => row.user_id).sort()).toEqual([...expected, ...expected].sort());
    expect(new Set(rows.map((row) => row.dedupe_key))).toEqual(
      new Set([
        noticeKey(doc, day),
        noticeKey(doc, newDate),
        `${noticeKey(doc, day)}:self`,
        `${noticeKey(doc, newDate)}:self`,
      ]),
    );
    expect(await outboxOf(doc)).toHaveLength(expected.length * 2);
  });
});
