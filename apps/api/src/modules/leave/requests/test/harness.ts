import { randomUUID } from 'node:crypto';

import {
  createDb,
  createStaffUser,
  createTenantWithEntity,
  employees,
  leaveTypePolicies,
  leaveTypes,
  leaveRequests,
  scoped,
} from '@bos/db';
import { createTestDatabase } from '@bos/db/testing';
import { eq } from 'drizzle-orm';
import type { AccessScope, Permission } from '@bos/contracts';
import type { Principal } from '../../../../platform/authz/principal';
import { AuditService } from '../../../../platform/audit/audit.service';
import type { Db } from '../../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../../platform/db/tx';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { WorkCalendarService } from '../../../work-calendar/work-calendar.service';
import { LeaveRequestsReadService } from '../leave-requests-read.service';
import { LeaveRequestsService } from '../leave-requests.service';
import { LeaveConflictsService } from '../../team-calendar/leave-conflicts';

export async function createLeaveHarness() {
  const testDb = await createTestDatabase();
  const { pool, db } = createDb(testDb.appUrl, { max: 5 });
  const apiDb = db as unknown as Db;
  const tenant = await createTenantWithEntity(pool);
  const scope: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const userId = (await createStaffUser(pool, { ...scope, idpOrgId: tenant.idpOrgId })).userId;
  const employeeId = randomUUID();
  await withTx(apiDb, scope, systemActor('h12-test'), (tx) =>
    tx.insert(employees).values({
      ...scope,
      id: employeeId,
      employeeNo: 'H12-001',
      userId,
      legalName: 'Anita Break',
      employmentType: 'permanent',
      status: 'active',
      gender: 'female',
      joinDate: '2020-01-01',
      createdBy: userId,
    }),
  );
  const typeId = randomUUID();
  const sensitiveTypeId = randomUUID();
  const policyId = randomUUID();
  const sensitivePolicyId = randomUUID();
  await withTx(apiDb, scope, systemActor('h12-test'), async (tx) => {
    await tx.insert(leaveTypes).values({
      ...scope,
      id: typeId,
      key: 'annual',
      name: 'Annual leave',
      paid: true,
      sensitive: false,
      status: 'active',
    });
    await tx.insert(leaveTypePolicies).values({
      ...scope,
      id: policyId,
      leaveTypeId: typeId,
      effectiveFrom: '2000-01-01',
      createdBy: userId,
      maxConsecutiveDays: 10,
      allowHalfDay: true,
    });
    await tx.insert(leaveTypes).values({
      ...scope,
      id: sensitiveTypeId,
      key: 'sick',
      name: 'Sick leave',
      paid: true,
      sensitive: true,
      status: 'active',
    });
    await tx.insert(leaveTypePolicies).values({
      ...scope,
      id: sensitivePolicyId,
      leaveTypeId: sensitiveTypeId,
      effectiveFrom: '2000-01-01',
      createdBy: userId,
      evidenceAfterDays: 2,
      maxConsecutiveDays: 10,
      allowHalfDay: true,
    });
  });
  const principal: Principal & { grants: Map<Permission, AccessScope> } = {
    userId,
    zitadelUserId: `z-${userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: tenant.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, AccessScope>([
      ['leave.request', 'own'],
      ['leave.read', 'own'],
    ]),
  };
  const caller = {
    current: () => ({
      scope,
      actor: { kind: 'user' as const, id: userId, correlationId: `h12-${randomUUID()}` },
      principal,
    }),
  };
  const employeeRef = {
    id: employeeId,
    employeeNo: 'H12-001',
    displayName: 'Anita Break',
    userId,
    gender: 'female',
    joinDate: '2020-01-01',
    exitDate: null,
    employmentType: 'permanent',
  };
  const employeesService = {
    requireEmployeeForUser: () => Promise.resolve(employeeRef),
    getEmployeeRef: () => Promise.resolve(employeeRef),
    employeeForUser: () => Promise.resolve(employeeRef),
    lockEmployee: () => Promise.resolve(),
  };
  const calendar = new WorkCalendarService(apiDb, caller);
  calendar.registerGenderLookup({ genderOf: () => Promise.resolve('female') });
  const config = {
    policyInForce: () =>
      Promise.resolve({
        id: policyId,
        evidenceAfterDays: null,
        maxConsecutiveDays: 10,
        allowHalfDay: true,
        allowNegative: false,
        negativeLimitDays: null,
        countNonWorkingDays: false,
        eligibility: {},
        payrollImpact: 'none',
      }),
  };
  const years = {
    yearFor: () =>
      Promise.resolve({
        id: randomUUID(),
        label: '2026/27',
        startDate: '2026-07-16',
        endDate: '2027-07-15',
      }),
  };
  const balances = {
    balanceOf: () => Promise.resolve('12.00'),
    writeEntry: () => Promise.resolve({ created: true }),
  };
  const retention = { isSet: () => Promise.resolve(false) };
  const documents = { listForOwner: () => Promise.resolve([]) };
  const approvals = {
    submit: () => Promise.resolve({ status: 'blocked' as const, requestId: randomUUID() }),
    cancel: () => Promise.resolve(undefined),
  };
  const notify = {
    notifyRole: (..._args: unknown[]) => Promise.resolve(undefined),
    notifyUser: (..._args: unknown[]) => Promise.resolve(undefined),
  };
  const audit = new AuditService(apiDb);
  const reporting = {
    functionalManagerOf: () => Promise.resolve(null),
    lineManagerFor: () => Promise.resolve({ userId: null }),
  };
  const service = new LeaveRequestsService(
    apiDb,
    caller,
    employeesService as never,
    reporting as never,
    config as never,
    years as never,
    balances as never,
    calendar,
    retention as never,
    documents as never,
    approvals as never,
    new NumberingService(),
    notify as never,
    audit,
    new LeaveRequestsReadService(apiDb),
    new LeaveConflictsService(),
    () => new Date('2026-12-07T06:00:00Z'),
  );
  return {
    testDb,
    pool,
    db: apiDb,
    scope,
    userId,
    employeeId,
    typeId,
    sensitiveTypeId,
    policyId,
    sensitivePolicyId,
    typeName: 'Annual leave',
    principal,
    caller,
    service,
    calendar,
    balances,
    years,
    retention,
    documents,
    approvals,
    notify,
    audit,
    read: new LeaveRequestsReadService(apiDb),
    done: async () => {
      await pool.end();
      await testDb.drop();
    },
  };
}

export type LeaveHarness = Awaited<ReturnType<typeof createLeaveHarness>>;

/** Create a normal draft through the service, then set a workflow state for an isolated service integration test. */
export async function seedRequestStatus(
  h: LeaveHarness,
  status: typeof leaveRequests.$inferSelect.status,
  input: {
    leaveTypeId?: string;
    startDate?: string;
    endDate?: string;
    startPart?: 'full' | 'first_half' | 'second_half';
    endPart?: 'full' | 'first_half' | 'second_half';
    reason?: string;
  } = {},
  extra: Partial<typeof leaveRequests.$inferInsert> = {},
) {
  const draft = await h.service.create({
    leaveTypeId: input.leaveTypeId ?? h.typeId,
    startDate: input.startDate ?? '2026-12-14',
    endDate: input.endDate ?? '2026-12-15',
    startPart: input.startPart ?? 'full',
    endPart: input.endPart ?? 'full',
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  });
  await withTx(h.db, h.scope, systemActor('h12-test'), async (tx) => {
    await tx
      .update(leaveRequests)
      .set({ status, updatedAt: new Date(), ...extra })
      .where(scoped(h.scope).where(leaveRequests, eq(leaveRequests.id, draft.id)));
  });
  return draft;
}
