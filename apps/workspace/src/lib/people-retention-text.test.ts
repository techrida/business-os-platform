import { RETENTION_DATA_CLASSES, type RetentionRunDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { lastRunText, RETENTION_CLASS_LABELS } from './people-retention-text';

const run = (outcome: RetentionRunDto['outcome'], purgedCount: number): RetentionRunDto => ({
  id: '11111111-1111-4111-8111-111111111111',
  runDate: '2026-12-05',
  dataClass: 'employee_file',
  retentionMonths: outcome === 'not_set' ? null : 12,
  cutOff: outcome === 'not_set' ? null : '2025-12-05',
  outcome,
  purgedCount,
  detail: {},
  createdAt: '2026-12-05T00:15:00+05:45',
});

describe('Retention texts', () => {
  it('the six labels follow the data classes in order', () => {
    expect(Object.keys(RETENTION_CLASS_LABELS)).toEqual([...RETENTION_DATA_CLASSES]);
  });

  it('lastRunText words each outcome', () => {
    expect(lastRunText(null)).toBeNull();
    expect(lastRunText(run('not_set', 0))).toBeNull();
    expect(lastRunText(run('nothing_due', 0))).toBe('Last run: nothing due');
    const purged = lastRunText(run('purged', 4));
    expect(purged).toMatch(/^Last run: /);
    expect(purged).toMatch(/, 4 removed$/);
  });
});
