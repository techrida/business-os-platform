import 'reflect-metadata';

import { RETENTION_DATA_CLASSES, retentionSettingKey, type SettingKey } from '@bos/contracts';
import {
  createStaffUser,
  createTenantWithEntity,
  employeeDocumentTypes,
  expenseAccounts,
  expenseCategories,
  holidayYears,
  leaveTypePolicies,
  leaveTypes,
  leaveYears,
  performanceTemplateVersions,
  performanceTemplates,
  shifts,
  workCalendarWeekendRules,
  workCalendars,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Db } from '../../platform/db/db.module';
import {
  READ_ONLY,
  systemActor,
  withTx,
  type DbTransaction,
  type TxScope,
} from '../../platform/db/tx';
import { SettingsService } from '../../platform/settings/settings.service';
import { PeopleGoLiveService } from './go-live.service';
import { RetentionService } from './retention.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const TODAY = '2026-12-05';
const SHIPPED_LEAVE_TYPES = [
  ['annual', 'Annual leave', true, false],
  ['sick', 'Sick leave', true, true],
  ['casual', 'Casual leave', true, false],
  ['maternity', 'Maternity leave', true, true],
  ['paternity', 'Paternity leave', true, true],
  ['bereavement', 'Bereavement leave', true, true],
  ['unpaid', 'Unpaid leave', false, false],
  ['compensatory', 'Compensatory leave', true, false],
  ['other', 'Other leave', true, false],
] as const;
const SHIPPED_DOCUMENT_TYPES = [
  ['Appointment letter', 'shared_with_employee', false, 'employment_file'],
  ['Contract', 'shared_with_employee', true, 'employment_file'],
  ['Identity copy', 'shared_with_employee', true, 'identity'],
  ['Academic certificate', 'shared_with_employee', false, 'employment_file'],
  ['Medical certificate', 'hr_only', false, 'medical'],
  ['Disciplinary note', 'hr_only', false, 'employment_file'],
] as const;

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  db = drizzle({ client: appPool });
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

interface World {
  scope: TxScope;
  userId: string;
  calendarId: string;
  service: PeopleGoLiveService;
}

async function newWorld(): Promise<World> {
  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId });
  const actor = { kind: 'user' as const, id: userId, correlationId: `h27-${crypto.randomUUID()}` };
  const [calendar] = await withTx(db, scope, actor, async (tx) => {
    const [createdCalendar] = await tx
      .insert(workCalendars)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        name: 'H27 test calendar',
        isDefault: true,
      })
      .returning({ id: workCalendars.id });
    if (!createdCalendar) throw new Error('H27 test calendar insert returned no row');

    await tx.insert(workCalendarWeekendRules).values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      calendarId: createdCalendar.id,
      effectiveFrom: '2020-01-01',
      weekendDays: [6, 7],
      confirmedAt: null,
      createdBy: userId,
    });
    await tx.insert(leaveTypes).values(
      SHIPPED_LEAVE_TYPES.map(([key, name, paid, sensitive]) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        key,
        name,
        paid,
        sensitive,
      })),
    );
    await tx.insert(employeeDocumentTypes).values(
      SHIPPED_DOCUMENT_TYPES.map(([name, defaultVisibility, tracksExpiry, retentionClass]) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        name,
        defaultVisibility,
        tracksExpiry,
        retentionClass,
        isDefault: true,
      })),
    );
    return [createdCalendar] as const;
  });

  return {
    scope,
    userId,
    calendarId: calendar.id,
    service: new PeopleGoLiveService(
      db,
      new RetentionService(new AuditService(db)),
      () => new Date(`${TODAY}T12:00:00+05:45`),
    ),
  };
}

const actorFor = (userId: string) => ({
  kind: 'user' as const,
  id: userId,
  correlationId: `h27-${crypto.randomUUID()}`,
});

async function checklist(world: World) {
  return withTx(
    db,
    world.scope,
    systemActor('people.go-live-test'),
    (tx) => world.service.checklist(tx, world.scope, TODAY),
    READ_ONLY,
  );
}

async function setSetting(world: World, key: SettingKey, value: unknown): Promise<void> {
  await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
    await new SettingsService(db).set(tx, key, value);
  });
}

async function turnsOk(world: World, key: string, change: () => Promise<void>): Promise<void> {
  const before = await checklist(world);
  await change();
  const after = await checklist(world);
  expect(after.items.find((item) => item.key === key)?.state, key).toBe('ok');
  for (const item of before.items) {
    if (item.key === key) continue;
    expect(after.items.find((next) => next.key === item.key)?.state, item.key).toBe(item.state);
  }
}

describe('People go-live checklist integration (H27 G2, G3)', () => {
  it('G2 a fresh entity is not ready; leave year basis and leave rules block', async () => {
    const world = await newWorld();
    const initial = await checklist(world);
    expect(initial.ready).toBe(false);
    for (const dataClass of RETENTION_DATA_CLASSES) {
      expect(initial.items.find((item) => item.key === `retention.${dataClass}`)?.state).toBe(
        'empty',
      );
    }
    expect(initial.items.find((item) => item.key === 'calendar.weekend_rule')?.state).toBe(
      'not_confirmed',
    );
    expect(initial.items.find((item) => item.key === 'leave.year_basis')?.state).toBe(
      'not_confirmed',
    );
    expect(initial.items.find((item) => item.key === 'leave.rules_confirmed')?.state).toBe('ok');
    expect(initial.items.find((item) => item.key === 'documents.types')?.state).toBe(
      'not_confirmed',
    );

    await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
      const [type] = await tx
        .select({ id: leaveTypes.id })
        .from(leaveTypes)
        .where(
          and(
            eq(leaveTypes.tenantId, world.scope.tenantId),
            eq(leaveTypes.organizationId, world.scope.organizationId),
            eq(leaveTypes.key, 'sick'),
          ),
        );
      if (!type) throw new Error('H27 seeded sick leave type is missing');
      await tx.update(leaveTypes).set({ status: 'active' }).where(eq(leaveTypes.id, type.id));
      await tx.insert(leaveTypePolicies).values({
        tenantId: world.scope.tenantId,
        organizationId: world.scope.organizationId,
        leaveTypeId: type.id,
        effectiveFrom: '2020-01-01',
        createdBy: world.userId,
        confirmedAt: null,
      });
    });
    expect(
      (await checklist(world)).items.find((item) => item.key === 'leave.rules_confirmed')?.state,
    ).toBe('not_confirmed');
  });

  it('G3 each row turns ok when its value is set', async () => {
    const world = await newWorld();

    for (const dataClass of RETENTION_DATA_CLASSES) {
      await turnsOk(world, `retention.${dataClass}`, () =>
        setSetting(world, retentionSettingKey(dataClass), 12),
      );
    }

    await turnsOk(world, 'calendar.weekend_rule', async () => {
      await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
        await tx
          .update(workCalendarWeekendRules)
          .set({ confirmedAt: new Date('2026-12-05T00:00:00Z') })
          .where(eq(workCalendarWeekendRules.tenantId, world.scope.tenantId));
      });
    });
    await turnsOk(world, 'calendar.holidays_published', async () => {
      await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
        await tx.insert(holidayYears).values({
          tenantId: world.scope.tenantId,
          organizationId: world.scope.organizationId,
          calendarId: world.calendarId,
          bsYear: 2083,
          status: 'published',
          publishedBy: world.userId,
          publishedAt: new Date('2026-12-05T00:00:00Z'),
        });
      });
    });
    await turnsOk(world, 'leave.year_basis', () =>
      setSetting(world, 'people.leave.year_basis', 'fiscal_year'),
    );
    await turnsOk(world, 'leave.year_open', async () => {
      await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
        await tx.insert(leaveYears).values({
          tenantId: world.scope.tenantId,
          organizationId: world.scope.organizationId,
          label: '2026/27',
          startDate: '2026-07-17',
          endDate: '2027-07-16',
          basis: 'fiscal_year',
          status: 'open',
        });
      });
    });

    await turnsOk(world, 'leave.private_types', async () => {
      await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
        await tx
          .update(leaveTypes)
          .set({ confirmedAt: new Date('2026-12-05T00:00:00Z'), confirmedBy: world.userId })
          .where(eq(leaveTypes.tenantId, world.scope.tenantId));
      });
    });
    await turnsOk(world, 'leave.types_active', async () => {
      await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
        await tx
          .update(leaveTypes)
          .set({ status: 'active' })
          .where(and(eq(leaveTypes.tenantId, world.scope.tenantId), eq(leaveTypes.key, 'sick')));
      });
    });
    const [activeType] = await db
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(
        and(
          eq(leaveTypes.tenantId, world.scope.tenantId),
          eq(leaveTypes.organizationId, world.scope.organizationId),
          eq(leaveTypes.key, 'sick'),
        ),
      );
    if (!activeType) throw new Error('H27 active leave type is missing');
    await turnsOk(world, 'leave.rules_confirmed', async () => {
      await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
        await tx.insert(leaveTypePolicies).values({
          tenantId: world.scope.tenantId,
          organizationId: world.scope.organizationId,
          leaveTypeId: activeType.id,
          effectiveFrom: '2020-01-01',
          createdBy: world.userId,
          confirmedAt: new Date('2026-12-05T00:00:00Z'),
          confirmedBy: world.userId,
        });
      });
    });

    await turnsOk(world, 'attendance.shift', async () => {
      await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
        await tx.insert(shifts).values({
          tenantId: world.scope.tenantId,
          organizationId: world.scope.organizationId,
          name: 'H27 shift',
          startTime: '09:00',
          endTime: '17:00',
          fullDayMinutes: 480,
          halfDayMinutes: 240,
          createdBy: world.userId,
          status: 'active',
        });
      });
    });
    await turnsOk(world, 'attendance.checkin_policy', () =>
      setSetting(world, 'people.attendance.checkin_policy', {
        photoRequired: false,
        locationRequired: false,
      }),
    );
    await turnsOk(world, 'attendance.consent_text', () =>
      setSetting(world, 'people.attendance.consent_text', 'I agree'),
    );

    await turnsOk(world, 'expense.categories', async () => {
      await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
        const [account] = await tx
          .insert(expenseAccounts)
          .values({
            tenantId: world.scope.tenantId,
            organizationId: world.scope.organizationId,
            code: 'H27',
            name: 'H27 test expense account',
          })
          .returning({ id: expenseAccounts.id });
        if (!account) throw new Error('H27 expense account insert returned no row');
        await tx.insert(expenseCategories).values({
          tenantId: world.scope.tenantId,
          organizationId: world.scope.organizationId,
          name: 'H27 test category',
          expenseAccountId: account.id,
          createdBy: world.userId,
          status: 'active',
        });
      });
    });
    await turnsOk(world, 'expense.bands', async () => {
      await setSetting(world, 'expense.band.management_npr', '100000');
      await setSetting(world, 'expense.band.founder_npr', '1000000');
    });
    await turnsOk(world, 'expense.advance_settlement_days', () =>
      setSetting(world, 'expense.advance.settlement_days', 30),
    );

    await turnsOk(world, 'performance.template', async () => {
      await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
        const [template] = await tx
          .insert(performanceTemplates)
          .values({
            tenantId: world.scope.tenantId,
            organizationId: world.scope.organizationId,
            name: 'H27 test template',
            createdBy: world.userId,
          })
          .returning({ id: performanceTemplates.id });
        if (!template) throw new Error('H27 performance template insert returned no row');
        await tx.insert(performanceTemplateVersions).values({
          tenantId: world.scope.tenantId,
          organizationId: world.scope.organizationId,
          templateId: template.id,
          versionNo: 1,
          spec: {
            ratingScale: {
              min: 1,
              max: 5,
              labels: [
                { value: 1, label: 'Needs improvement' },
                { value: 5, label: 'Excellent' },
              ],
            },
            sections: [],
            goalsEnabled: false,
          },
          status: 'published',
          publishedBy: world.userId,
          publishedAt: new Date('2026-12-05T00:00:00Z'),
          createdBy: world.userId,
        });
      });
    });
    await turnsOk(world, 'documents.types', async () => {
      await withTx(db, world.scope, actorFor(world.userId), async (tx) => {
        await tx
          .update(employeeDocumentTypes)
          .set({ isDefault: false })
          .where(eq(employeeDocumentTypes.tenantId, world.scope.tenantId));
      });
    });

    const final = await checklist(world);
    expect(final.ready).toBe(true);
    expect(final.items.every((item) => item.state === 'ok')).toBe(true);
  });
});
