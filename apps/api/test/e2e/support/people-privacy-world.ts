// Supertest exposes route JSON as `any`; this e2e builds fixtures from the live route contracts.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
import { randomUUID } from 'node:crypto';

import {
  PEOPLE_AUDIT_RECORD_TYPES,
  PEOPLE_PROPOSED_GRANTS,
  RETENTION_DATA_CLASSES,
} from '@bos/contracts';
import {
  createCostCenter,
  createExpenseAccount,
  rolePermissions,
  userEntities,
  userRoles,
  users,
} from '@bos/db';
import { type Db } from '../../../src/platform/db/tx';
import { and, eq } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { bsMonthOfDay, kathmanduDateString } from '@bos/locale';
import {
  PRIVACY_VIEWERS,
  PRIVACY_VIEWER_ROLES,
  type PrivacyViewer,
} from '../../../src/test/people-privacy-matrix';
import { systemActor, withTx, type TxScope } from '../../../src/platform/db/tx';
import { AttendanceDaysService } from '../../../src/modules/attendance/days/attendance-days.service';
import type { E2eContext } from '../global-setup';
import { createIsolatedStaffOrg, minimalPdf, ownerUrlOf } from './fixtures';
import type { TestApp } from './app';
import { seedKernelRows } from '../../../../../tools/seed-zitadel/src/db-seed';

type Viewer = PrivacyViewer | 'auditor';
type UserIds = Record<Viewer, string>;

export interface PeoplePrivacyWorld {
  scope: TxScope;
  tokens: Readonly<Record<Viewer, string>>;
  userIds: Readonly<UserIds>;
  ids: {
    S: string;
    M: string;
    O: string;
    D1: string;
    D2: string;
    LR: string;
    approvalRequestId: string;
    DAY: string;
    EC: string;
    BANK: string;
    IMPORT: string;
    PAYROLL: string;
    LEAVE_TYPE: string;
    LEAVE_TYPE_NAME: string;
    PR: string;
  };
  db: Db;
  pool: Pool;
  get(viewer: Viewer, path: string): Promise<{ status: number; body: any }>;
  close(): Promise<void>;
}

export interface SeededPeoplePrivacyUsers {
  scope: TxScope;
  userIds: Readonly<UserIds>;
  pool: Pool;
  ownerPool: Pool;
  db: Db;
  org: { zitadelOrgId: string };
  close(): Promise<void>;
}

const SUMMARY = (body: unknown): string => JSON.stringify(body);

export async function seedPeoplePrivacyUsers(e2e: E2eContext): Promise<SeededPeoplePrivacyUsers> {
  const isolated = await createIsolatedStaffOrg(e2e);
  const scope = { tenantId: isolated.tenantId, organizationId: isolated.staff.organizationId };
  const pool = new Pool({ connectionString: e2e.databaseUrl, max: 2 });
  const ownerPool = new Pool({ connectionString: ownerUrlOf(e2e.databaseUrl), max: 2 });
  const db = drizzle({ client: pool }) as NodePgDatabase as Db;
  try {
    const client = await pool.connect();
    try {
      await seedKernelRows(client, { ...scope, correlationId: 'e2e-people-privacy' });
    } finally {
      client.release();
    }

    const userIds = {} as UserIds;
    await withTx(db, scope, systemActor('e2e-people-privacy'), async (tx) => {
      const keys: readonly Viewer[] = [...PRIVACY_VIEWERS, 'auditor'];
      for (const key of keys) {
        const zitadelUserId = `e2e-ppriv-${key}`;
        const [row] = await tx
          .insert(users)
          .values({
            tenantId: scope.tenantId,
            idpOrgId: isolated.staff.idpOrgId,
            zitadelUserId,
            email: `${key}@e2e-ppriv.test`,
            displayName: `Privacy ${key}`,
            status: 'active',
          })
          .returning({ id: users.id });
        if (row === undefined) throw new Error(`user insert for ${key} returned no row`);
        userIds[key] = row.id;
        await tx.insert(userEntities).values({ ...scope, userId: row.id, isDefault: true });
        const roleKey = key === 'auditor' ? 'sales' : PRIVACY_VIEWER_ROLES[key];
        await tx.insert(userRoles).values({
          tenantId: scope.tenantId,
          userId: row.id,
          roleKey,
          source: 'zitadel',
        });
      }

      for (const [roleKey, grants] of Object.entries(PEOPLE_PROPOSED_GRANTS)) {
        for (const [permission, scopeValue] of Object.entries(grants)) {
          await tx
            .insert(rolePermissions)
            .values({ tenantId: scope.tenantId, roleKey, permission, scope: scopeValue })
            .onConflictDoUpdate({
              target: [
                rolePermissions.tenantId,
                rolePermissions.roleKey,
                rolePermissions.permission,
              ],
              set: { scope: scopeValue },
            });
        }
      }
      const [hrPerformanceRead] = await tx
        .select({ scope: rolePermissions.scope })
        .from(rolePermissions)
        .where(
          and(
            eq(rolePermissions.tenantId, scope.tenantId),
            eq(rolePermissions.roleKey, PRIVACY_VIEWER_ROLES.hr),
            eq(rolePermissions.permission, 'performance.read'),
          ),
        );
      if (hrPerformanceRead?.scope !== 'all') {
        throw new Error(
          `H27 privacy world expected ${PRIVACY_VIEWER_ROLES.hr}/performance.read=all, got ${hrPerformanceRead?.scope ?? 'missing'}`,
        );
      }
      await tx
        .delete(rolePermissions)
        .where(
          and(eq(rolePermissions.tenantId, scope.tenantId), eq(rolePermissions.roleKey, 'sales')),
        );
      await tx.insert(rolePermissions).values({
        tenantId: scope.tenantId,
        roleKey: 'sales',
        permission: 'audit.read',
        scope: 'all',
      });
    });

    return {
      scope,
      userIds,
      pool,
      ownerPool,
      db,
      org: { zitadelOrgId: isolated.staff.zitadelOrgId },
      async close() {
        await Promise.all([pool.end(), ownerPool.end()]);
      },
    };
  } catch (error) {
    await Promise.all([pool.end(), ownerPool.end()]);
    throw error;
  }
}

type WriteMethod = 'POST' | 'PUT' | 'PATCH';

async function write(
  t: TestApp,
  tokens: Readonly<Record<Viewer, string>>,
  viewer: Viewer,
  method: WriteMethod,
  path: string,
  body: Record<string, unknown>,
  expectedStatus: number,
): Promise<any> {
  const builder =
    method === 'POST'
      ? t.http().post(path)
      : method === 'PUT'
        ? t.http().put(path)
        : t.http().patch(path);
  const response = await builder
    .set('authorization', `Bearer ${tokens[viewer]}`)
    .set('idempotency-key', randomUUID())
    .send(body);
  if (response.status !== expectedStatus) {
    throw new Error(`${method} ${path} as ${viewer}: ${response.status} ${SUMMARY(response.body)}`);
  }
  return response.body;
}

async function get(
  t: TestApp,
  tokens: Readonly<Record<Viewer, string>>,
  viewer: Viewer,
  path: string,
) {
  const response = await t.http().get(path).set('authorization', `Bearer ${tokens[viewer]}`);
  return { status: response.status, body: response.body };
}

async function createEmployee(
  t: TestApp,
  tokens: Readonly<Record<Viewer, string>>,
  userId: string,
  employeeNo: string,
): Promise<{ id: string; version: number }> {
  const body = await write(
    t,
    tokens,
    'founder',
    'POST',
    '/v1/employees',
    {
      employeeNo,
      legalName: `Privacy ${employeeNo}`,
      employmentType: 'permanent',
      joinDate: '2025-01-01',
      userId,
    },
    201,
  );
  const activated = await write(
    t,
    tokens,
    'founder',
    'POST',
    `/v1/employees/${body.id}/activate`,
    { expectedVersion: body.version },
    200,
  );
  return { id: activated.id, version: activated.version };
}

/** After startApp: mint personas, then create the API records used by X1-X4. */
export async function buildPeoplePrivacyWorld(
  t: TestApp,
  seeded: SeededPeoplePrivacyUsers,
): Promise<PeoplePrivacyWorld> {
  const tokens = {} as Record<Viewer, string>;
  for (const key of [...PRIVACY_VIEWERS, 'auditor'] as const) {
    tokens[key] = await t.token(seeded.org, {
      userId: `e2e-ppriv-${key}`,
      roles: [key === 'auditor' ? 'sales' : PRIVACY_VIEWER_ROLES[key]],
    });
  }

  // Configure retention before starting the worker so its first scheduled tick cannot consume
  // today's idempotent run with the empty defaults.
  for (const dataClass of RETENTION_DATA_CLASSES) {
    await write(
      t,
      tokens,
      'hr',
      'PUT',
      `/v1/admin/settings/people.retention.${dataClass}`,
      { value: 1, expectedVersion: null },
      200,
    );
  }

  const created = await Promise.all([
    createEmployee(t, tokens, seeded.userIds.self, 'PP-1'),
    createEmployee(t, tokens, seeded.userIds.manager, 'PP-2'),
    createEmployee(t, tokens, seeded.userIds.other_staff, 'PP-3'),
  ]);
  const [selfEmployee, managerEmployee, otherEmployee] = created;
  const bankIdToken = await t.issuer.mintIdToken({
    sub: 'e2e-ppriv-hr',
    authTime: Math.floor(Date.now() / 1000),
    audience: '320000000000000002',
  });
  const bankAccount = await t
    .http()
    .post(`/v1/employees/${selfEmployee.id}/bank-accounts`)
    .set('authorization', `Bearer ${tokens.hr}`)
    .set('idempotency-key', randomUUID())
    .set('x-bos-id-token', bankIdToken)
    .send({
      bankName: 'H27 privacy bank',
      accountName: 'Privacy self',
      accountNumber: '001234567890',
      isPrimary: true,
    });
  if (bankAccount.status !== 201) {
    throw new Error(
      `POST /v1/employees/${selfEmployee.id}/bank-accounts as hr: ${bankAccount.status} ${SUMMARY(bankAccount.body)}`,
    );
  }
  const device = await write(
    t,
    tokens,
    'hr',
    'POST',
    '/v1/attendance/devices',
    {
      name: 'H27 privacy device',
      serialNo: `H27-${randomUUID()}`,
      transport: 'file_import',
    },
    201,
  );
  const importResponse = await t
    .http()
    .post(
      `/v1/attendance/imports/preview?deviceId=${encodeURIComponent(device.id)}&format=csv_basic&filename=H27%20privacy%20import.csv`,
    )
    .set('authorization', `Bearer ${tokens.hr}`)
    .set('content-type', 'application/octet-stream')
    .send(
      Buffer.from(
        'device_user_id,punched_at,punch_type,verify_mode\nH27-PP-1,2026-01-01 09:00,IN,FP',
      ),
    );
  if (importResponse.status !== 201) {
    throw new Error(
      `POST /v1/attendance/imports/preview as hr: ${importResponse.status} ${SUMMARY(importResponse.body)}`,
    );
  }
  const personal = await write(
    t,
    tokens,
    'founder',
    'PATCH',
    `/v1/employees/${selfEmployee.id}/personal`,
    { expectedVersion: selfEmployee.version, personal: { dateOfBirth: '1995-04-01' } },
    200,
  );
  void personal;
  await write(
    t,
    tokens,
    'founder',
    'POST',
    `/v1/employees/${selfEmployee.id}/managers`,
    {
      managerEmployeeId: managerEmployee.id,
      kind: 'functional',
      effectiveFrom: '2025-01-01',
    },
    201,
  );

  const typeReply = await get(t, tokens, 'hr', '/v1/people/document-types');
  if (typeReply.status !== 200 || !Array.isArray(typeReply.body)) {
    throw new Error(
      `GET /v1/people/document-types as hr: ${typeReply.status} ${SUMMARY(typeReply.body)}`,
    );
  }
  let documentType = typeReply.body.find((item: { status?: string }) => item.status === 'active');
  if (documentType === undefined) {
    documentType = await write(
      t,
      tokens,
      'hr',
      'POST',
      '/v1/people/document-types',
      {
        name: 'H27 privacy evidence',
        defaultVisibility: 'shared_with_employee',
        tracksExpiry: false,
        retentionClass: 'medical',
      },
      201,
    );
  }
  const pdf = minimalPdf();
  async function createDocument(filename: string, visibility: 'shared_with_employee' | 'hr_only') {
    const body = await write(
      t,
      tokens,
      'hr',
      'POST',
      `/v1/employees/${selfEmployee.id}/documents`,
      {
        docTypeId: documentType.id,
        visibility,
        filename,
        declaredMime: 'application/pdf',
        sizeBytes: pdf.length,
      },
      201,
    );
    const upload = await t
      .http()
      .put(body.uploadPath)
      .set('authorization', `Bearer ${tokens.hr}`)
      .set('idempotency-key', randomUUID())
      .set('content-type', 'application/pdf')
      .send(pdf);
    if (upload.status !== 200) {
      throw new Error(`PUT ${body.uploadPath} as hr: ${upload.status} ${SUMMARY(upload.body)}`);
    }
    return body.document.id as string;
  }
  const D1 = await createDocument('shared-evidence.pdf', 'shared_with_employee');
  const D2 = await createDocument('restricted-evidence.pdf', 'hr_only');

  const today = kathmanduDateString(new Date());
  const { bsYear } = bsMonthOfDay(today);
  let periods = await write(
    t,
    tokens,
    'hr',
    'POST',
    '/v1/attendance/periods/ensure',
    { bsYear },
    200,
  );
  let currentPeriod = periods
    .filter(
      (period: { periodEnd?: string }) =>
        period.periodEnd !== undefined && period.periodEnd < today,
    )
    .sort((left: { periodEnd: string }, right: { periodEnd: string }) =>
      right.periodEnd.localeCompare(left.periodEnd),
    )[0];
  if (currentPeriod === undefined) {
    periods = await write(
      t,
      tokens,
      'hr',
      'POST',
      '/v1/attendance/periods/ensure',
      { bsYear: bsYear - 1 },
      200,
    );
    currentPeriod = periods
      .filter(
        (period: { periodEnd?: string }) =>
          period.periodEnd !== undefined && period.periodEnd < today,
      )
      .sort((left: { periodEnd: string }, right: { periodEnd: string }) =>
        right.periodEnd.localeCompare(left.periodEnd),
      )[0];
  }
  if (currentPeriod === undefined) {
    throw new Error(`No ended attendance period in BS ${bsYear} or ${bsYear - 1}`);
  }
  const lockedPeriod = await write(
    t,
    tokens,
    'hr',
    'POST',
    `/v1/attendance/periods/${currentPeriod.id}/lock`,
    { expectedVersion: currentPeriod.version },
    200,
  );
  const payrollRegister = await write(
    t,
    tokens,
    'hr',
    'POST',
    '/v1/payroll-inputs/registers',
    { periodId: lockedPeriod.id },
    201,
  );
  const leaveTypeReply = await get(t, tokens, 'hr', '/v1/leave/types');
  if (leaveTypeReply.status !== 200 || !Array.isArray(leaveTypeReply.body)) {
    throw new Error(
      `GET /v1/leave/types as hr: ${leaveTypeReply.status} ${SUMMARY(leaveTypeReply.body)}`,
    );
  }
  let leaveType = leaveTypeReply.body.find(
    (item: { sensitive?: boolean; status?: string }) => item.sensitive && item.status !== 'retired',
  );
  if (leaveType === undefined) {
    const suffix = randomUUID()
      .replace(/[^a-f]/g, '')
      .slice(0, 6)
      .padEnd(6, 'a');
    leaveType = await write(
      t,
      tokens,
      'hr',
      'POST',
      '/v1/leave/types',
      { key: `ppriv_${suffix}`, name: 'Privacy leave', paid: true, sensitive: true },
      201,
    );
  }
  let inForcePolicy = leaveType.policyInForce;
  if (inForcePolicy === null || inForcePolicy === undefined) {
    const updatedType = await write(
      t,
      tokens,
      'hr',
      'POST',
      `/v1/leave/types/${leaveType.id}/policies`,
      {
        expectedVersion: leaveType.version,
        policy: {
          effectiveFrom: '2000-01-01',
          accrualMethod: 'none',
          accrualDays: null,
          maxBalanceDays: null,
          carryForwardCapDays: null,
          carryForwardExpiryMonths: null,
          eligibility: {},
          evidenceAfterDays: null,
          maxConsecutiveDays: null,
          allowHalfDay: true,
          allowNegative: true,
          negativeLimitDays: '10.00',
          countNonWorkingDays: false,
          payrollImpact: 'none',
        },
      },
      201,
    );
    leaveType = updatedType;
    inForcePolicy = updatedType.policyInForce;
  }
  if (inForcePolicy !== null && inForcePolicy !== undefined && !inForcePolicy.confirmed) {
    leaveType = await write(
      t,
      tokens,
      'hr',
      'POST',
      `/v1/leave/types/${leaveType.id}/policies/${inForcePolicy.id}/confirm`,
      { expectedVersion: leaveType.version },
      200,
    );
  }
  if (leaveType.status !== 'active') {
    leaveType = await write(
      t,
      tokens,
      'hr',
      'POST',
      `/v1/leave/types/${leaveType.id}/activate`,
      { expectedVersion: leaveType.version },
      200,
    );
  }
  const yearReply = await get(t, tokens, 'hr', '/v1/leave/years');
  if (yearReply.status !== 200 || !Array.isArray(yearReply.body)) {
    throw new Error(`GET /v1/leave/years as hr: ${yearReply.status} ${SUMMARY(yearReply.body)}`);
  }
  let leaveYear = yearReply.body.find(
    (item: { status?: string; startDate?: string; endDate?: string }) =>
      item.status === 'open' &&
      item.startDate !== undefined &&
      item.endDate !== undefined &&
      item.startDate <= today &&
      item.endDate >= today,
  );
  if (leaveYear === undefined) {
    const year = Number(today.slice(0, 4));
    leaveYear = await write(
      t,
      tokens,
      'hr',
      'POST',
      '/v1/leave/years',
      { label: `H27 ${year}`, startDate: `${year}-01-01`, endDate: `${year}-12-31` },
      201,
    );
  }
  const leaveDay = (() => {
    const step = (iso: string, delta: number): string => {
      const date = new Date(`${iso}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + delta);
      return date.toISOString().slice(0, 10);
    };
    const isWeekday = (iso: string): boolean => {
      const day = new Date(`${iso}T00:00:00Z`).getUTCDay();
      return day !== 0 && day !== 6;
    };
    const minDate = typeof leaveYear.startDate === 'string' ? leaveYear.startDate : today;
    const maxDate = typeof leaveYear.endDate === 'string' ? leaveYear.endDate : today;
    for (let offset = 0; offset < 7; offset += 1) {
      const candidate = step(today, offset);
      if (candidate >= minDate && candidate <= maxDate && isWeekday(candidate)) return candidate;
    }
    for (let offset = 1; offset < 7; offset += 1) {
      const candidate = step(today, -offset);
      if (candidate >= minDate && candidate <= maxDate && isWeekday(candidate)) return candidate;
    }
    return today;
  })();
  const leaveRequest = await write(
    t,
    tokens,
    'self',
    'POST',
    '/v1/leave/requests',
    {
      leaveTypeId: leaveType.id,
      startDate: leaveDay,
      endDate: leaveDay,
      startPart: 'full',
      endPart: 'full',
      reason: 'Seeded private reason',
    },
    201,
  );
  const submittedLeave = await write(
    t,
    tokens,
    'self',
    'POST',
    `/v1/leave/requests/${leaveRequest.id}/submit`,
    { expectedVersion: leaveRequest.version },
    200,
  );
  if (typeof submittedLeave.approvalRequestId !== 'string') {
    throw new Error(
      `POST /v1/leave/requests/${leaveRequest.id}/submit returned no approvalRequestId: ${SUMMARY(submittedLeave)}`,
    );
  }

  const consentSetting = await write(
    t,
    tokens,
    'hr',
    'PUT',
    '/v1/admin/settings/people.attendance.consent_text',
    { value: 'I agree', expectedVersion: null },
    200,
  );
  void consentSetting;
  const consentState = await get(t, tokens, 'self', '/v1/attendance/consent');
  if (consentState.status !== 200) {
    throw new Error(
      `GET /v1/attendance/consent as self: ${consentState.status} ${SUMMARY(consentState.body)}`,
    );
  }
  await write(
    t,
    tokens,
    'self',
    'POST',
    '/v1/attendance/consent/accept',
    { consentVersion: consentState.body.consentVersion, textSha256: consentState.body.textSha256 },
    200,
  );
  const checkin = await write(
    t,
    tokens,
    'self',
    'POST',
    '/v1/attendance/checkins',
    {
      direction: 'in',
      clientTime: new Date().toISOString(),
      workMode: 'office',
      location: { status: 'captured', latitude: 27.7, longitude: 85.3, accuracyM: 5 },
    },
    201,
  );
  const shift = await write(
    t,
    tokens,
    'founder',
    'POST',
    '/v1/attendance/shifts',
    {
      name: 'H27 privacy shift',
      startTime: '09:00',
      endTime: '17:00',
      breakMinutes: 60,
      graceInMinutes: 10,
      graceOutMinutes: 10,
      fullDayMinutes: 420,
      halfDayMinutes: 210,
      overtimeAfterMinutes: null,
    },
    201,
  );
  await write(
    t,
    tokens,
    'founder',
    'POST',
    '/v1/attendance/shift-assignments',
    {
      employeeId: selfEmployee.id,
      shiftId: shift.id,
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      effectiveFrom: today,
    },
    201,
  );
  await write(
    t,
    tokens,
    'founder',
    'POST',
    '/v1/attendance/recalculate',
    { from: today, to: today },
    200,
  );
  const days = t.app.get(AttendanceDaysService);
  await withTx(seeded.db, seeded.scope, systemActor('attendance.calc'), async (tx) => {
    await days.drainBatch(tx, seeded.scope, new Date());
  });

  const costCenter = await createCostCenter(seeded.ownerPool, seeded.scope);
  const expenseAccount = await createExpenseAccount(seeded.ownerPool, seeded.scope);
  const categories = await get(t, tokens, 'finance', '/v1/expenses/categories');
  if (categories.status !== 200 || !Array.isArray(categories.body)) {
    throw new Error(
      `GET /v1/expenses/categories as finance: ${categories.status} ${SUMMARY(categories.body)}`,
    );
  }
  let category = categories.body.find((item: { status?: string }) => item.status === 'active');
  if (category === undefined) {
    category = await write(
      t,
      tokens,
      'finance',
      'POST',
      '/v1/expenses/categories',
      {
        name: 'H27 privacy expense',
        expenseAccountId: expenseAccount.id,
        receiptRequired: false,
      },
      201,
    );
  }
  const claim = await write(
    t,
    tokens,
    'self',
    'POST',
    '/v1/expenses/claims',
    { purpose: 'Privacy matrix expense', costCenterId: costCenter.costCenterId },
    201,
  );
  const claimWithLine = await write(
    t,
    tokens,
    'self',
    'PUT',
    `/v1/expenses/claims/${claim.id}/lines`,
    {
      expectedVersion: claim.version,
      lines: [
        {
          expenseDate: today,
          amount: '100.00',
          taxAmount: '0.00',
          categoryId: category.id,
          currency: 'NPR',
          paymentMethod: 'cash',
          receiptDocumentIds: [],
        },
      ],
    },
    200,
  );
  const submittedClaim = await write(
    t,
    tokens,
    'self',
    'POST',
    `/v1/expenses/claims/${claim.id}/submit`,
    { expectedVersion: claimWithLine.version },
    200,
  );
  void submittedClaim;

  const project = await write(
    t,
    tokens,
    'founder',
    'POST',
    '/v1/projects',
    {
      name: 'H27 privacy feedback project',
      type: 'service',
      projectManagerUserId: seeded.userIds.other_staff,
      description: 'Project used to invite a PM review part in the H27 privacy proof.',
    },
    201,
  );
  await write(
    t,
    tokens,
    'founder',
    'POST',
    `/v1/employees/${selfEmployee.id}/managers`,
    {
      managerEmployeeId: otherEmployee.id,
      kind: 'project',
      projectId: project.id,
      effectiveFrom: `${Number(today.slice(0, 4))}-01-01`,
    },
    201,
  );

  const year = Number(today.slice(0, 4));
  const spec = {
    ratingScale: { min: 1, max: 5, labels: [{ value: 3, label: 'Meets expectations' }] },
    sections: [
      {
        id: 'feedback',
        title: 'Feedback',
        answeredBy: ['self', 'manager', 'pm_feedback'],
        questions: [{ id: 'q1', label: 'Comments', kind: 'text', required: true, weight: null }],
      },
    ],
    goalsEnabled: false,
  };
  const template = await write(
    t,
    tokens,
    'hr',
    'POST',
    '/v1/performance/templates',
    { name: 'H27 privacy review', spec },
    201,
  );
  const versionId = template.versions[0].id as string;
  await write(
    t,
    tokens,
    'hr',
    'POST',
    `/v1/performance/templates/${template.id}/versions/${versionId}/publish`,
    { expectedVersion: 1 },
    200,
  );
  const cycle = await write(
    t,
    tokens,
    'hr',
    'POST',
    '/v1/performance/cycles',
    {
      name: 'H27 privacy cycle',
      periodStart: `${year}-01-01`,
      periodEnd: `${year}-12-31`,
      templateVersionId: versionId,
    },
    201,
  );
  await write(
    t,
    tokens,
    'hr',
    'PUT',
    `/v1/performance/cycles/${cycle.id}/participants`,
    { expectedVersion: cycle.version, employeeIds: [selfEmployee.id] },
    200,
  );
  const openedCycle = await write(
    t,
    tokens,
    'hr',
    'POST',
    `/v1/performance/cycles/${cycle.id}/open`,
    { expectedVersion: cycle.version + 1 },
    200,
  );
  const cycleDetail = await get(t, tokens, 'hr', `/v1/performance/cycles/${cycle.id}`);
  if (cycleDetail.status !== 200 || !Array.isArray(cycleDetail.body.reviews)) {
    throw new Error(
      `GET /v1/performance/cycles/${cycle.id} as hr: ${cycleDetail.status} ${SUMMARY(cycleDetail.body)}`,
    );
  }
  const PR = cycleDetail.body.reviews[0]?.id;
  if (typeof PR !== 'string') throw new Error('H27 performance cycle produced no review');
  const selfReview = await write(
    t,
    tokens,
    'self',
    'PUT',
    `/v1/performance/reviews/${PR}/parts/self`,
    { answers: { q1: { rating: null, text: 'Seeded self answer' } } },
    200,
  );
  const selfPart = selfReview.parts.find((part: { partKind: string }) => part.partKind === 'self');
  await write(
    t,
    tokens,
    'self',
    'POST',
    `/v1/performance/reviews/${PR}/parts/self/submit`,
    { expectedVersion: selfPart.version },
    200,
  );
  const afterSelfPhase = await write(
    t,
    tokens,
    'hr',
    'POST',
    `/v1/performance/cycles/${cycle.id}/advance`,
    { expectedVersion: openedCycle.version },
    200,
  );
  const managerReview = await write(
    t,
    tokens,
    'manager',
    'PUT',
    `/v1/performance/reviews/${PR}/parts/manager`,
    {
      answers: { q1: { rating: null, text: 'Seeded manager answer' } },
      managerRating: 4,
    },
    200,
  );
  const managerPart = managerReview.parts.find(
    (part: { partKind: string }) => part.partKind === 'manager',
  );
  await write(
    t,
    tokens,
    'manager',
    'POST',
    `/v1/performance/reviews/${PR}/parts/manager/submit`,
    { expectedVersion: managerPart.version },
    200,
  );
  const afterManagerPhase = await write(
    t,
    tokens,
    'hr',
    'POST',
    `/v1/performance/cycles/${cycle.id}/advance`,
    { expectedVersion: afterSelfPhase.version },
    200,
  );
  await write(
    t,
    tokens,
    'manager',
    'POST',
    `/v1/performance/reviews/${PR}/invite-pm`,
    { projectId: project.id },
    200,
  );
  const pmDraft = await get(t, tokens, 'other_staff', `/v1/performance/reviews/${PR}`);
  if (pmDraft.status !== 200) {
    throw new Error(
      `GET /v1/performance/reviews/${PR} as other_staff: ${pmDraft.status} ${SUMMARY(pmDraft.body)}`,
    );
  }
  const draftPmPart = pmDraft.body.parts.find(
    (part: { partKind: string }) => part.partKind === 'pm_feedback',
  );
  const pmReview = await write(
    t,
    tokens,
    'other_staff',
    'PUT',
    `/v1/performance/reviews/${PR}/parts/pm_feedback`,
    {
      projectId: project.id,
      expectedVersion: draftPmPart.version,
      answers: { q1: { rating: null, text: 'Seeded pm answer' } },
    },
    200,
  );
  const pmPart = pmReview.parts.find(
    (part: { partKind: string }) => part.partKind === 'pm_feedback',
  );
  const submittedPmReview = await write(
    t,
    tokens,
    'other_staff',
    'POST',
    `/v1/performance/reviews/${PR}/parts/pm_feedback/submit`,
    { projectId: project.id, expectedVersion: pmPart.version },
    200,
  );
  if (typeof submittedPmReview.version !== 'number') {
    throw new Error(`PM submit response has no review version: ${SUMMARY(submittedPmReview)}`);
  }
  const moderated = await write(
    t,
    tokens,
    'hr',
    'POST',
    `/v1/performance/reviews/${PR}/moderate`,
    {
      expectedVersion: submittedPmReview.version,
      moderationNote: 'Seeded moderation note',
    },
    200,
  );
  void moderated;
  void afterManagerPhase;
  void leaveYear;
  void checkin;

  return {
    scope: seeded.scope,
    tokens,
    userIds: seeded.userIds,
    db: seeded.db,
    pool: seeded.pool,
    ids: {
      S: selfEmployee.id,
      M: managerEmployee.id,
      O: otherEmployee.id,
      D1,
      D2,
      LR: leaveRequest.id,
      approvalRequestId: submittedLeave.approvalRequestId,
      DAY: today,
      EC: claim.id,
      BANK: bankAccount.body.id,
      IMPORT: importResponse.body.id,
      PAYROLL: payrollRegister.id,
      LEAVE_TYPE: leaveType.id,
      LEAVE_TYPE_NAME: leaveType.name,
      PR,
    },
    get: (viewer, path) => get(t, tokens, viewer, path),
    close: () => seeded.close(),
  };
}

// H01's list is a contract array. Keep a helper here for X2 to seed one event per listed type.
export const PEOPLE_PRIVACY_AUDIT_TYPES: readonly string[] = PEOPLE_AUDIT_RECORD_TYPES;
