// The operator alert rule list (X-G04). Later units append their own rule keys; the first eight must stay.
import { describe, expect, it } from 'vitest';

import { ALERT_RULES } from './alerts.js';

describe('ALERT_RULES', () => {
  it('lists the first eight alert rules, each once', () => {
    expect(ALERT_RULES).toEqual(
      expect.arrayContaining([
        'queue.backlog',
        'queue.failed',
        'worker.heartbeat',
        'outbox.dead',
        'outbox.oldest',
        'backup.stale',
        'database.growth',
        'storage.growth',
      ]),
    );
    expect(new Set(ALERT_RULES).size).toBe(ALERT_RULES.length);
    for (const rule of ALERT_RULES) expect(rule).toMatch(/^[a-z_]+\.[a-z_]+$/);
  });
});
