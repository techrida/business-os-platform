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
    expect(svc.evaluate({ ...base, firing: false }, t0 + 33 * 60_000).state.status).toBe(
      'resolved',
    );
    expect(svc.activeAlerts()).toHaveLength(0);
  });
});

it('limits alerts to the tenant, organization and authorized surface and never includes event details', () => {
  const svc = new DiagAlertsService();
  const envelope = {
    binding: { tenantId: 'a', organizationId: 'org' },
    webBuild: 'v1',
    surface: 'portal',
    batch: {
      lost: [{ count: 3 }],
      events: Array.from({ length: 3 }, () => ({
        route: 'lead.new',
        kind: 'error',
        stage: 'action_missing',
        detail: { title: 'private' },
      })),
    },
  } as unknown as Parameters<typeof svc.observe>[0];
  const receipt = { accepted: 97 } as Parameters<typeof svc.observe>[1];
  svc.observe(envelope, receipt, 180, 0);
  expect(svc.forScope('b', 'org', true, 0)).toEqual([]);
  expect(svc.forScope('a', 'other', true, 0)).toEqual([]);
  expect(svc.forScope('a', 'org', false, 0)).toEqual([]);
  const alerts = svc.forScope('a', 'org', true, 0);
  expect(alerts.map((a) => a.rule).sort()).toEqual([
    'drop_ratio',
    'failure_burst',
    'missing_action',
  ]);
  expect(JSON.stringify(alerts)).not.toContain('private');
  svc.observe(envelope, receipt, 180, 300000);
  svc.observe(envelope, receipt, 1, 600000);
  expect(svc.forScope('a', 'org', true, 600000).map((a) => a.rule)).toContain('ingest_latency');
  expect(svc.forScope('a', 'org', true, 2400000)).toEqual([]);
});
