import { describe, expect, it } from 'vitest';

import { DiagAlertsService } from './activity-alerts.service';

describe('DiagAlertsService', () => {
  it('deduplicates within 30 minutes and resolves only after two healthy windows', () => {
    const svc = new DiagAlertsService();
    const t0 = 1_000_000;
    const base = {
      rule: 'missing_action' as const,
      surface: 'workspace',
      release: 'v0.8.11',
      severity: 'critical' as const,
      summary: 'First missing Server Action',
    };

    expect(svc.evaluate({ ...base, firing: true }, t0).notify).toBe(true);
    expect(svc.evaluate({ ...base, firing: true }, t0 + 60_000).notify).toBe(false);
    expect(svc.evaluate({ ...base, firing: true }, t0 + 31 * 60_000).notify).toBe(true);

    // First healthy window stays firing
    expect(svc.evaluate({ ...base, firing: false }, t0 + 32 * 60_000).state.status).toBe('firing');
    // Second healthy window resolves
    expect(svc.evaluate({ ...base, firing: false }, t0 + 33 * 60_000).state.status).toBe('resolved');
    expect(svc.activeAlerts()).toHaveLength(0);
  });
});
