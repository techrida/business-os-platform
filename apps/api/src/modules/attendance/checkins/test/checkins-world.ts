// The integration world of P7 H18: tenant A has two entities, and tenant B supplies a second tenant boundary. The
// API role runs the services with RLS; the owner role seeds fixtures and inspects queue rows.
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type CreateCheckinBody,
  type Permission,
  type RoleKey,
  type Scope,
  type SettingKey,
  type SettingValue,
} from '@bos/contracts';
import {
  attendanceCheckins,
  attendanceConsents,
  attendanceRecalcQueue,
  createStaffUser,
  createTenantWithEntity,
  documentVersions,
  documents,
  idempotencyKeys,
  scoped,
  settings,
  type DbHandle,
} from '@bos/db';
import { and, desc, eq, sql } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import type { Db } from '../../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../../platform/db/tx';
import { runAsTestCaller } from '../../../../testing/request-context.test-helpers';
import { RetentionService } from '../../../people-retention/retention.service';
import { EmployeesService } from '../../../employees/employees.service';
import { ReportingLineService } from '../../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../../employees/structure/structure-read.service';
import {
  addEmployee,
  addEntity,
  closeStructureWorld,
  createStructureWorld,
} from '../../../employees/structure/test/harness';
import { AttendanceCaller } from '../../attendance.caller';
import { AttendanceConsentService } from '../consent.service';
import { CheckinPhotoOwnerPolicy } from '../checkin-photo.policy';
import { AttendanceCheckinsService } from '../checkins.service';

type CheckinsUserKey =
  | 'self'
  | 'other'
  | 'hr'
  | 'founder'
  | 'management'
  | 'finance'
  | 'manager'
  | 'accountant'
  | 'noEmployee'
  | 'a2'
  | 'b1';

export interface CheckinsWorld {
  db: Db;
  ownerPool: DbHandle['pool'];
  scopeA1: TxScope;
  scopeA2: TxScope;
  scopeB1: TxScope;
  users: Record<CheckinsUserKey, string>;
  employees: { e1: string; e2: string; e4: string; e5: string };
  consent: AttendanceConsentService;
  checkins: AttendanceCheckinsService;
  policy: CheckinPhotoOwnerPolicy;
  clock: { now: Date };
  setSetting<K extends SettingKey>(scope: TxScope, key: K, value: SettingValue<K>): Promise<void>;
  reset(scope: TxScope): Promise<void>;
  asCaller<T>(principal: Principal, fn: () => Promise<T>): Promise<T>;
  principalOf(role: RoleKey, userId: string): Principal;
  body(
    direction: CreateCheckinBody['direction'],
    location?: CreateCheckinBody['location'],
  ): CreateCheckinBody;
  insertCheckin(
    scope: TxScope,
    employeeId: string,
    values?: Partial<typeof attendanceCheckins.$inferInsert>,
  ): Promise<typeof attendanceCheckins.$inferSelect>;
  insertDocument(
    ownerType: string,
    ownerId: string,
    status?: 'awaiting_content' | 'quarantined' | 'clean' | 'infected' | 'rejected' | 'scan_failed',
    scope?: TxScope,
  ): Promise<string>;
  close(): Promise<void>;
}

export async function checkinsWorld(): Promise<CheckinsWorld> {
  const a1 = await createStructureWorld();
  const a2 = await addEntity(a1);
  const { db, ownerDb: ownerTxDb, ownerPool, appPool, scope: scopeA1 } = a1;
  const scopeA2 = a2.scope;
  const tenantB = await createTenantWithEntity(appPool);
  const scopeB1 = { tenantId: tenantB.tenantId, organizationId: tenantB.organizationId };
  const keys: CheckinsUserKey[] = [
    'self',
    'other',
    'hr',
    'founder',
    'management',
    'finance',
    'manager',
    'accountant',
    'noEmployee',
    'a2',
    'b1',
  ];
  const roles: Record<CheckinsUserKey, RoleKey> = {
    self: 'sales',
    other: 'sales',
    hr: 'hr',
    founder: 'founder',
    management: 'management',
    finance: 'finance',
    manager: 'sales',
    accountant: 'accountant',
    noEmployee: 'sales',
    a2: 'sales',
    b1: 'sales',
  };
  const users = {} as Record<CheckinsUserKey, string>;
  const userScopes = new Map<string, TxScope>();
  const userIdpOrgIds = new Map<string, string>();
  for (const key of keys) {
    const scope = key === 'a2' ? scopeA2 : key === 'b1' ? scopeB1 : scopeA1;
    const idpOrgId = key === 'b1' ? tenantB.idpOrgId : a1.idpOrgId;
    const { userId } = await createStaffUser(appPool, {
      ...scope,
      idpOrgId,
      roleKeys: [roles[key]],
    });
    users[key] = userId;
    userScopes.set(userId, scope);
    userIdpOrgIds.set(userId, idpOrgId);
  }

  let activePrincipal: Principal | null = null;
  const caller = new AttendanceCaller() as AttendanceCaller & {
    current(): { scope: TxScope; actor: Actor; principal: Principal };
  };
  caller.current = () => {
    if (activePrincipal === null) throw new Error('checkinsWorld: no active caller');
    return {
      scope: { tenantId: activePrincipal.tenantId, organizationId: activePrincipal.organizationId },
      actor: { kind: 'user', id: activePrincipal.userId, correlationId: 'it-checkins' },
      principal: activePrincipal,
    };
  };
  const audit = new AuditService(db);
  const employeesService = new EmployeesService(
    db,
    caller,
    audit,
    new StructureReadService(db, caller, new ReportingLineService()),
  );

  const b1 = { ...a1, scope: scopeB1, idpOrgId: tenantB.idpOrgId, hrUserId: users.b1 };
  const employeeIds = {
    e1: (await addEmployee(a1, { userId: users.self, employeeNo: 'H18-E1', legalName: 'H18-E1' }))
      .employeeId,
    e2: (await addEmployee(a1, { userId: users.other, employeeNo: 'H18-E2', legalName: 'H18-E2' }))
      .employeeId,
    e4: (await addEmployee(a2, { userId: users.a2, employeeNo: 'H18-E4', legalName: 'H18-E4' }))
      .employeeId,
    e5: (await addEmployee(b1, { userId: users.b1, employeeNo: 'H18-E5', legalName: 'H18-E5' }))
      .employeeId,
  };

  function principalOf(role: RoleKey, userId: string): Principal {
    const scope = userScopes.get(userId);
    if (scope === undefined) throw new Error(`checkinsWorld: unknown user ${userId}`);
    const grants = new Map<Permission, Scope>(
      Object.entries(DEFAULT_ROLE_PERMISSIONS[role]) as [Permission, Scope][],
    );
    // H18's privacy proof uses the named HR location-reader grant, which is enabled for the test HR principal.
    if (role === 'hr') grants.set('attendance.location.read', 'all');
    return {
      userId,
      zitadelUserId: `zitadel-${userId}`,
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: userIdpOrgIds.get(userId)!,
      roles: [role],
      departmentId: null,
      status: 'active',
      grants,
    };
  }

  async function asCaller<T>(principal: Principal, fn: () => Promise<T>): Promise<T> {
    const old = activePrincipal;
    activePrincipal = principal;
    try {
      return await runAsTestCaller('it-checkins', principal, fn);
    } finally {
      activePrincipal = old;
    }
  }

  async function setSetting<K extends SettingKey>(
    scope: TxScope,
    key: K,
    value: SettingValue<K>,
  ): Promise<void> {
    await withTx(ownerTxDb, scope, systemActor('test'), async (tx) => {
      const [last] = await tx
        .select({ version: settings.version })
        .from(settings)
        .where(
          and(
            eq(settings.tenantId, scope.tenantId),
            eq(settings.organizationId, scope.organizationId),
            eq(settings.key, key),
          ),
        )
        .orderBy(desc(settings.version))
        .limit(1);
      await tx.execute(sql`
        INSERT INTO app.settings (tenant_id, organization_id, key, version, value, created_by)
        VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${key}::text,
                ${(last?.version ?? 0) + 1}, ${JSON.stringify(value)}::jsonb, NULL)
      `);
    });
  }

  async function reset(scope: TxScope): Promise<void> {
    await withTx(ownerTxDb, scope, systemActor('test'), async (tx) => {
      await tx.delete(attendanceCheckins).where(scoped(scope).where(attendanceCheckins));
      await tx.delete(attendanceConsents).where(scoped(scope).where(attendanceConsents));
      await tx
        .delete(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.tenantId, scope.tenantId),
            eq(idempotencyKeys.organizationId, scope.organizationId),
          ),
        );
      await tx
        .delete(attendanceRecalcQueue)
        .where(
          and(
            eq(attendanceRecalcQueue.tenantId, scope.tenantId),
            eq(attendanceRecalcQueue.organizationId, scope.organizationId),
          ),
        );
    });
  }

  for (const scope of [scopeA1, scopeA2, scopeB1]) {
    await setSetting(scope, 'people.attendance.consent_text', 'Terms v1');
    await setSetting(scope, 'people.attendance.checkin_policy', {
      photoRequired: true,
      locationRequired: true,
    });
    await setSetting(scope, 'people.retention.checkin_photo', 3);
    await setSetting(scope, 'people.retention.checkin_location', 3);
  }

  const clock = { now: new Date('2026-12-07T03:15:00.000Z') };
  const retention = new RetentionService(audit);
  const consent = new AttendanceConsentService(db, caller, employeesService);
  const checkins = new AttendanceCheckinsService(
    db,
    caller,
    employeesService,
    consent,
    retention,
    () => clock.now,
  );
  const policy = new CheckinPhotoOwnerPolicy(db);
  const principal = principalOf('sales', users.self);
  activePrincipal = principal;

  async function insertCheckin(
    scope: TxScope,
    employeeId: string,
    values: Partial<typeof attendanceCheckins.$inferInsert> = {},
  ): Promise<typeof attendanceCheckins.$inferSelect> {
    return await withTx(ownerTxDb, scope, systemActor('test'), async (tx) => {
      const [existingConsent] = await tx
        .select({ id: attendanceConsents.id })
        .from(attendanceConsents)
        .where(
          and(
            eq(attendanceConsents.tenantId, scope.tenantId),
            eq(attendanceConsents.organizationId, scope.organizationId),
            eq(attendanceConsents.employeeId, employeeId),
          ),
        )
        .limit(1);
      const consentId =
        existingConsent?.id ??
        (
          await tx
            .insert(attendanceConsents)
            .values({
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              employeeId,
              consentVersion: 1,
              textSha256: 'a'.repeat(64),
            })
            .returning({ id: attendanceConsents.id })
        )[0]!.id;
      const [row] = await tx
        .insert(attendanceCheckins)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId,
          direction: 'in',
          serverTime: clock.now,
          workDate: '2026-12-07',
          clientTime: clock.now,
          latitude: '27.717200',
          longitude: '85.324000',
          accuracyM: '12.00',
          locationStatus: 'captured',
          photoStatus: 'pending',
          workMode: 'office',
          consentId,
          ...values,
        })
        .returning();
      if (row === undefined) throw new Error('checkinsWorld: check-in was not inserted');
      return row;
    });
  }

  async function insertDocument(
    ownerType: string,
    ownerId: string,
    status:
      | 'awaiting_content'
      | 'quarantined'
      | 'clean'
      | 'infected'
      | 'rejected'
      | 'scan_failed' = 'quarantined',
    scope: TxScope = scopeA1,
  ): Promise<string> {
    return await withTx(ownerTxDb, scope, systemActor('test'), async (tx) => {
      const [document] = await tx
        .insert(documents)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          ownerType,
          ownerId,
        })
        .returning({ id: documents.id });
      if (document === undefined) throw new Error('checkinsWorld: document was not inserted');
      const [version] = await tx
        .insert(documentVersions)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          documentId: document.id,
          version: 1,
          filename: 'selfie.png',
          declaredMime: 'image/png',
          sizeBytes: 64,
          storageKey: `${scope.tenantId}/${randomUUID()}`,
          status,
        })
        .returning({ id: documentVersions.id });
      if (version === undefined)
        throw new Error('checkinsWorld: document version was not inserted');
      await tx
        .update(documents)
        .set({ currentVersionId: version.id })
        .where(eq(documents.id, document.id));
      return document.id;
    });
  }

  return {
    db,
    ownerPool,
    scopeA1,
    scopeA2,
    scopeB1,
    users,
    employees: employeeIds,
    consent,
    checkins,
    policy,
    clock,
    setSetting,
    reset,
    asCaller,
    principalOf,
    body(
      direction,
      location = { status: 'captured', latitude: 27.7172, longitude: 85.324, accuracyM: 12 },
    ) {
      return {
        direction,
        clientTime: '2026-12-07T03:14:00.000Z',
        workMode: 'office',
        location,
      };
    },
    insertCheckin,
    insertDocument,
    close: () => closeStructureWorld(a1),
  };
}
