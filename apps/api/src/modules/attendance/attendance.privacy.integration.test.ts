// Who sees attendance raw data (P7 unit H17, test V1; AC-11 of plan parts/design-people.md:454): the row "Raw device
// punches, import batches" says HR and the Founder see it and nobody else. The probe resolves the permission the real
// list routes declare (@Can on the controllers), asks the real `can()` decision for the viewer, and only when it allows
// reads the seeded device and preview batch through the real services. Real: migrations, the app role, the controllers'
// metadata and can(); the caller is faked because there is no HTTP request.
// Run: pnpm --filter @bos/api exec vitest run src/modules/attendance/attendance.privacy.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import { createDb, createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/can';
import { can } from '../../platform/authz/can';
import { CAN_KEY } from '../../platform/authz/decorators';
import type { Db } from '../../platform/db/db.module';
import {
  definePrivacyRows,
  PRIVACY_VIEWER_ROLES,
  PRIVACY_VIEWERS,
  privacyPrincipal,
  runPrivacyMatrix,
  type PrivacyOutcome,
  type PrivacyViewer,
  type PrivacyWorld,
} from '../../test/people-privacy-matrix';
import type { AttendanceCaller } from './attendance.caller';
import { AttendanceDevicesController } from './devices.controller';
import { AttendanceDevicesService } from './devices.service';
import { AttendanceImportsController } from './imports.controller';
import { AttendanceImportsService } from './imports.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

interface AttendancePrivacyWorld extends PrivacyWorld {
  deviceId: string;
  batchId: string;
  db: Db;
  audit: AuditService;
  clock: () => Date;
}

let testDb: TestDatabase;
let dbHandle: ReturnType<typeof createDb> | undefined;
let world: AttendancePrivacyWorld | undefined;

beforeAll(async () => {
  testDb = await createTestDatabase();
  dbHandle = createDb(testDb.appUrl, { max: 4 });
  const db = dbHandle.db as unknown as Db;

  const tenant = await createTenantWithEntity(dbHandle.pool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const userIds = {} as Record<PrivacyViewer, string>;
  for (const viewer of PRIVACY_VIEWERS) {
    const { userId } = await createStaffUser(dbHandle.pool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: [PRIVACY_VIEWER_ROLES[viewer]],
    });
    userIds[viewer] = userId;
  }

  const built: AttendancePrivacyWorld = {
    scope,
    userIds,
    deviceId: '',
    batchId: '',
    db,
    audit: new AuditService(db),
    clock: () => new Date('2026-12-07T06:00:00Z'),
  };

  // Seed the two rows the matrix reads with the HR viewer through the real services: one device, one preview batch.
  const hr = callerFor(built, privacyPrincipal(built, 'hr'));
  const device = await new AttendanceDevicesService(db, hr).create({
    name: 'Privacy front door',
    serialNo: `PRIV-${randomUUID()}`,
    transport: 'file_import',
  });
  const batch = await new AttendanceImportsService(db, hr, built.audit, built.clock).preview(
    { deviceId: device.id, format: 'zk_attlog', filename: 'privacy.dat' },
    Buffer.from('101\t2026-12-01 09:00:00\t1\t0'),
  );
  built.deviceId = device.id;
  built.batchId = batch.id;
  world = built;
});

afterAll(async () => {
  await dbHandle?.close();
  await testDb?.drop();
});

/** The caller a service receives in a matrix probe: the viewer's own scope, actor and principal. */
function callerFor(w: AttendancePrivacyWorld, principal: Principal): AttendanceCaller {
  return {
    current: () => ({
      scope: w.scope,
      actor: { kind: 'user' as const, id: principal.userId, correlationId: 'privacy-matrix' },
      principal,
    }),
  };
}

/** The permission both raw-read list routes declare; a drifting @Can changes every outcome below. */
function rawReadPermission(): Permission {
  const fromImports = Reflect.getMetadata(
    CAN_KEY,
    AttendanceImportsController.prototype.list,
  ) as Permission | undefined;
  const fromDevices = Reflect.getMetadata(
    CAN_KEY,
    AttendanceDevicesController.prototype.listDevices,
  ) as Permission | undefined;
  if (fromImports === undefined || fromDevices === undefined) {
    throw new Error('an attendance raw-read route declares no @Can permission');
  }
  if (fromImports !== fromDevices) {
    throw new Error(`attendance raw-read routes disagree: ${fromImports} and ${fromDevices}`);
  }
  return fromImports;
}

/** A viewer sees the row when the route's permission allows them and both real lists return the seeded rows. */
async function probe(
  w: AttendancePrivacyWorld,
  _viewer: PrivacyViewer,
  principal: Principal,
): Promise<PrivacyOutcome> {
  const permission = rawReadPermission();
  if (!can(principal, permission).allowed) return 'hidden';
  const caller = callerFor(w, principal);
  const devices = await new AttendanceDevicesService(w.db, caller).list();
  const imports = new AttendanceImportsService(w.db, caller, w.audit, w.clock);
  const { items } = await imports.list({ limit: 50, offset: 0 });
  return devices.some((device) => device.id === w.deviceId) &&
    items.some((batch) => batch.id === w.batchId)
    ? 'sees'
    : 'hidden';
}

const ROWS = definePrivacyRows<AttendancePrivacyWorld>([
  {
    data: 'Raw device punches, import batches',
    expect: {
      self: 'hidden',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe,
  },
]);

describe('attendance raw-read guard', () => {
  it('the device and import lists both need attendance.raw.read', () => {
    expect(rawReadPermission()).toBe('attendance.raw.read');
  });
});

runPrivacyMatrix(
  'raw punches and imports: only HR and the founder',
  () => {
    if (world === undefined) throw new Error('the attendance privacy world was not built');
    return world;
  },
  ROWS,
);
