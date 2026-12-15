// The eight alert rules, the monthly size report and formatBytes: pure functions, no clock, no I/O.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/alerts/alert-rules.test.ts
import { describe, expect, it } from 'vitest';

import { evaluateRules, formatBytes, monthlySizeReport, type OpsSnapshot } from './alert-rules';
import type { RestoreDrillLast } from './alerts.store';
import type { QueueCounts } from './queue-counts';

const NOW_MS = Date.parse('2027-03-10T12:00:00Z');
const NOW_SEC = NOW_MS / 1000;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** A quiet system: a fresh heartbeat, empty queues, no outbox rows, no size history. */
function snapshot(over: Partial<OpsSnapshot> = {}): OpsSnapshot {
  return {
    nowMs: NOW_MS,
    startedAtMs: NOW_MS - 3_600_000,
    lastHeartbeatSeconds: NOW_SEC - 5,
    queues: [],
    backlogSince: {},
    backupLastSuccessSeconds: { database: null, files: null },
    restoreDrillLast: null,
    outbox: { pending: 0, sending: 0, sent: 0, dead: 0, cancelled: 0 },
    oldestPendingSeconds: null,
    recentDead: [],
    databaseSizeBytes: 0,
    databaseSizeBytesWeekAgo: null,
    fileStoreSizeBytes: 0,
    fileStoreSizeBytesWeekAgo: null,
    ...over,
  };
}

function queue(over: Partial<QueueCounts> = {}): QueueCounts {
  return {
    queue: 'outbox',
    waiting: 0,
    active: 0,
    delayed: 0,
    failed: 0,
    recentFailed: [],
    ...over,
  };
}

const rules = (s: OpsSnapshot): string[] => evaluateRules(s).map((o) => o.rule);

describe('evaluateRules', () => {
  it.each([
    [501, NOW_SEC - 299, 0],
    [501, NOW_SEC - 300, 1],
    [500, NOW_SEC - 900, 0],
    [900, undefined, 0],
  ])(
    'queue.backlog fires only after five minutes above 500 (waiting %i, since %s)',
    (waiting, since, count) => {
      const list = evaluateRules(
        snapshot({
          queues: [queue({ waiting })],
          backlogSince: since === undefined ? {} : { outbox: since },
        }),
      ).filter((o) => o.rule === 'queue.backlog');
      expect(list).toHaveLength(count);
      if (count === 1) expect(list[0]?.dedupeKey).toBe(`queue.backlog:outbox:${since}`);
    },
  );

  it('queue.failed names the newest failed job', () => {
    const list = evaluateRules(
      snapshot({
        queues: [
          queue({
            queue: 'documents.scan',
            failed: 2,
            recentFailed: [
              { jobId: 'j2', jobName: 'docs.scan', finishedAtMs: NOW_MS - 1_000 },
              { jobId: 'j1', jobName: 'docs.scan', finishedAtMs: NOW_MS - 2_000 },
            ],
          }),
        ],
      }),
    );
    expect(list).toHaveLength(1);
    expect(list[0]?.dedupeKey).toBe('queue.failed:documents.scan:j2');
    expect(list[0]?.message).toContain('2 failed');
  });

  it.each([
    ['last heartbeat 59 s ago', NOW_SEC - 59, NOW_MS - 3_600_000, 0],
    ['last heartbeat 60 s ago', NOW_SEC - 60, NOW_MS - 3_600_000, 1],
    ['never, started 30 s ago', 0, NOW_MS - 30_000, 0],
    ['never, started 61 s ago', 0, NOW_MS - 61_000, 1],
  ])(
    'worker.heartbeat fires after the stale window, with a grace period for a new worker (%s)',
    (_label, lastHeartbeatSeconds, startedAtMs, count) => {
      expect(
        rules(snapshot({ lastHeartbeatSeconds, startedAtMs })).filter(
          (r) => r === 'worker.heartbeat',
        ),
      ).toHaveLength(count);
    },
  );

  it('outbox.dead fires once per dead row and resend', () => {
    const list = evaluateRules(
      snapshot({
        recentDead: [
          { id: 'row-1', template: 'approval.requested', resendCount: 0 },
          { id: 'row-2', template: 'invite.sent', resendCount: 2 },
        ],
      }),
    );
    expect(list.map((o) => o.dedupeKey)).toEqual(['outbox.dead:row-1:0', 'outbox.dead:row-2:2']);
    expect(list[0]?.message).toContain('approval.requested');
    expect(list[1]?.message).toContain('invite.sent');
    for (const o of list) expect(o.message).not.toContain('@');
  });

  it('cancelled outbox rows do not trigger dead or oldest rules', () => {
    const list = rules(
      snapshot({
        outbox: { pending: 0, sending: 0, sent: 0, dead: 0, cancelled: 4 },
      }),
    );

    expect(list).not.toContain('outbox.dead');
    expect(list).not.toContain('outbox.oldest');
  });

  it.each([
    [null, 0],
    [899, 0],
    [900, 1],
  ])('outbox.oldest fires at fifteen minutes (%s s)', (oldestPendingSeconds, count) => {
    expect(
      rules(snapshot({ oldestPendingSeconds })).filter((r) => r === 'outbox.oldest'),
    ).toHaveLength(count);
  });

  it.each<[string, RestoreDrillLast | null, string[]]>([
    ['no drill ever published', null, []],
    ['a pass 1 day old', { result: 'pass', at: NOW_SEC - 86_400, step: null }, []],
    [
      'a failure an hour ago',
      { result: 'fail', at: NOW_SEC - 3600, step: 'restore' },
      [`restore_drill.failed:fail:${NOW_SEC - 3600}`],
    ],
    [
      'a pass 8 days + 1 s old',
      { result: 'pass', at: NOW_SEC - 8 * 86_400 - 1, step: null },
      ['restore_drill.failed:stale:2027-03-10'],
    ],
    [
      'a failure 9 days old',
      { result: 'fail', at: NOW_SEC - 9 * 86_400, step: 'restore' },
      [
        `restore_drill.failed:fail:${NOW_SEC - 9 * 86_400}`,
        'restore_drill.failed:stale:2027-03-10',
      ],
    ],
  ])(
    'restore_drill.failed fires once per failed run and when no drill finished for 8 days (%s)',
    (_label, restoreDrillLast, keys) => {
      const list = evaluateRules(snapshot({ restoreDrillLast })).filter(
        (o) => o.rule === 'restore_drill.failed',
      );
      expect(list.map((o) => o.dedupeKey)).toEqual(keys);
      if (restoreDrillLast?.result === 'fail')
        expect(list[0]?.message).toBe(
          'The restore drill failed at step restore. Run backup/restore-drill.sh on the server to see why.',
        );
      if (restoreDrillLast?.at === NOW_SEC - 8 * 86_400 - 1)
        expect(list[0]?.message).toBe(
          'The last restore drill finished 8 days ago. It should run every week.',
        );
    },
  );

  it.each([
    ['both null', { database: null, files: null }, []],
    [
      'database 26 h + 1 s old',
      { database: NOW_SEC - 26 * 3600 - 1, files: null },
      ['backup.stale:database:2027-03-10'],
    ],
    ['files exactly 26 h old', { database: null, files: NOW_SEC - 26 * 3600 }, []],
  ] as const)(
    'backup.stale fires per kind after 26 hours and never without a heartbeat (%s)',
    (_label, backupLastSuccessSeconds, keys) => {
      const list = evaluateRules(snapshot({ backupLastSuccessSeconds })).filter(
        (o) => o.rule === 'backup.stale',
      );
      expect(list.map((o) => o.dedupeKey)).toEqual(keys);
    },
  );

  it.each([
    [null, 5 * GIB, 0],
    [GIB, 1.2 * GIB, 0],
    [GIB, 1.2 * GIB + 1, 1],
    [50 * MIB, 500 * MIB, 0],
  ])(
    'database.growth fires above 20 percent in 7 days on a base of 100 MiB or more (%s to %s)',
    (databaseSizeBytesWeekAgo, databaseSizeBytes, count) => {
      expect(
        rules(snapshot({ databaseSizeBytes, databaseSizeBytesWeekAgo })).filter(
          (r) => r === 'database.growth',
        ),
      ).toHaveLength(count);
    },
  );

  it('storage.growth fires on the same test for stored files', () => {
    const list = evaluateRules(
      snapshot({ fileStoreSizeBytes: 2 * GIB, fileStoreSizeBytesWeekAgo: GIB }),
    );
    expect(list).toEqual([
      {
        rule: 'storage.growth',
        dedupeKey: 'storage.growth:2027-03-10',
        message: 'Stored files grew 100% in 7 days: 1.0 GiB to 2.0 GiB.',
      },
    ]);
  });

  it('the monthly size report appears on the first UTC day only', () => {
    const first = monthlySizeReport(snapshot({ nowMs: Date.parse('2027-02-01T00:00:30Z') }));
    expect(first?.rule).toBe('database.growth');
    expect(first?.dedupeKey).toBe('growth.report:2027-02');
    expect(monthlySizeReport(snapshot({ nowMs: Date.parse('2027-02-02T00:00:30Z') }))).toBeNull();
  });

  it.each([
    [900, '900 B'],
    [12288, '12.0 KiB'],
    [335544320, '320.0 MiB'],
    [1610612736, '1.5 GiB'],
  ])('formatBytes prints binary units with one decimal (%i)', (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});
