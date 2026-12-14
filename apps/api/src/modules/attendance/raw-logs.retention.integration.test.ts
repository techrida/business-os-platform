// Integration tests of the raw punch retention handler (P7 unit H17, tests T1 and T2): the handler counts the due
// punches per batch for the audit trail and deletes only through the owner function; the worker-safe core module
// registers it. Real: migrations, the app role with RLS, the imports service that writes the batches.
// Faked: the caller (no HTTP request) and the fixed clock.
// Run: pnpm --filter @bos/api exec vitest run src/modules/attendance/raw-logs.retention.integration.test.ts
import 'reflect-metadata';

import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { CoreConfig } from '../../platform/config/config';
import { DB } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { RetentionService } from '../people-retention/retention.service';
import { AttendanceCoreModule } from './attendance.core.module';
import { AttendanceDevicesService } from './devices.service';
import { AttendanceImportsService } from './imports.service';
import { RawPunchesRetentionHandler } from './raw-logs.retention';
import { attendanceWorld, fileOf, type AttendanceWorld } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const CUT_OFF = '2026-06-01';
/** rawPunchCutOff('2026-06-01'): the start of that Kathmandu day. */
const BEFORE = '2026-05-31T18:15:00.000Z';

let world: AttendanceWorld;
let handler: RawPunchesRetentionHandler;
let imports: AttendanceImportsService;
let deviceId = '';

beforeAll(async () => {
  world = await attendanceWorld(drizzle);
  handler = new RawPunchesRetentionHandler(world.audit);
  imports = new AttendanceImportsService(
    world.db,
    world.caller(world.userA1),
    world.audit,
    world.clock,
  );
  const devices = new AttendanceDevicesService(world.db, world.caller(world.userA1));
  const created = await devices.create({
    name: 'Retention device',
    serialNo: 'SN-T1',
    transport: 'file_import',
  });
  deviceId = created.id;
});

afterAll(async () => {
  await world?.close();
});

/** A committed batch of two punches: one due before the cut-off, one after it. */
async function committedBatch(deviceUser: string, key: string): Promise<string> {
  const preview = await imports.preview(
    { deviceId, format: 'zk_attlog', filename: `${deviceUser}.dat` },
    fileOf([
      `${deviceUser}\t2026-01-10 09:00:00\t1\t0`,
      `${deviceUser}\t2026-11-30 09:00:00\t1\t0`,
    ]),
  );
  await imports.commit(preview.id, { expectedVersion: 1 }, key);
  return preview.id;
}

/** The handler's own transaction: the owner function needs the scope set by withTx. */
function purge(): Promise<number> {
  return withTx(world.db, world.scopeA1, systemActor('test'), async (tx) =>
    handler.purge(tx, world.scopeA1, CUT_OFF),
  );
}

async function rawCount(beforeTheCutOff: boolean): Promise<number> {
  const { rows } = await world.ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app.raw_attendance_logs
      WHERE tenant_id = $1 AND organization_id = $2
        AND ($3::boolean = false OR punched_at < $4::timestamptz)`,
    [world.scopeA1.tenantId, world.scopeA1.organizationId, beforeTheCutOff, BEFORE],
  );
  return rows[0]?.n ?? 0;
}

type PurgedEvent = {
  entity_id: string;
  meta: { count: number; before: string };
};

async function purgedEvents(): Promise<PurgedEvent[]> {
  const { rows } = await world.ownerPool.query<PurgedEvent>(
    `SELECT entity_id, meta FROM audit.audit_events
      WHERE tenant_id = $1 AND action = 'attendance.raw.purged'
      ORDER BY entity_id`,
    [world.scopeA1.tenantId],
  );
  return rows;
}

describe('the raw punch retention handler', () => {
  it('T1 the handler purges through the owner function and audits per batch', async () => {
    const first = await committedBatch('701', 't1-first');
    const second = await committedBatch('702', 't1-second');
    expect(await rawCount(false)).toBe(4);

    expect(await purge()).toBe(2);
    expect(await rawCount(true)).toBe(0);
    expect(await rawCount(false)).toBe(2);

    const events = await purgedEvents();
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.entity_id).sort()).toEqual([first, second].sort());
    for (const event of events) {
      expect(event.meta).toEqual({ count: 1, before: BEFORE });
    }

    // A second call finds nothing due; it writes no new event.
    expect(await purge()).toBe(0);
    expect(await purgedEvents()).toHaveLength(2);
  });

  it('T2 the handler registers itself in the worker-safe module', async () => {
    @Global()
    @Module({
      providers: [
        { provide: DB, useValue: world.db },
        {
          provide: CoreConfig,
          useValue: {
            FILES_ROOT: '/tmp/bos-attendance-worker-test',
            VALKEY_URL: 'redis://127.0.0.1:1',
            DOCUMENTS_SCAN_MODE: 'off',
          },
        },
      ],
      exports: [DB, CoreConfig],
    })
    class TestPlatformModule {}

    @Module({ providers: [{ provide: NotifyService, useValue: {} }], exports: [NotifyService] })
    class TestNotifyModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [TestPlatformModule, AttendanceCoreModule],
    })
      .overrideModule(NotifyModule)
      .useModule(TestNotifyModule)
      .compile();
    try {
      await moduleRef.init();
      const retention = moduleRef.get(RetentionService, { strict: false });
      const handlers = retention.handlersFor('raw_punches');
      expect(handlers.map((registered) => registered.key)).toContain('attendance.raw_punches');
      expect(
        handlers.find((registered) => registered.key === 'attendance.raw_punches'),
      ).toBeInstanceOf(RawPunchesRetentionHandler);
    } finally {
      await moduleRef.close();
    }
  });
});
