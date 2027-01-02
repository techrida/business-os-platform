// Internal-only diagnostics alert evaluator.
// Deliberately isolated from AlertsService.raise and Discord webhooks:
// no external notification is ever sent without separate explicit authorization.
import type { ActivityIngestEnvelope, ActivityReceipt } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

export type DiagAlertRule =
  | 'missing_action'
  | 'failure_burst'
  | 'drop_ratio'
  | 'critical_drop'
  | 'ingest_latency'
  | 'queue_high'
  | 'silence_with_activity'
  | 'purge_lag'
  | 'disk_warn'
  | 'disk_halt';

export interface DiagAlertObservation {
  rule: DiagAlertRule;
  surface: string;
  release: string;
  severity: 'warn' | 'critical';
  summary: string;
  firing: boolean;
}

export interface DiagAlertState {
  key: string;
  rule: DiagAlertRule;
  severity: 'warn' | 'critical';
  surface: string;
  release: string;
  status: 'firing' | 'resolved';
  lastFiredAtMs: number;
  healthyWindows: number;
  summary: string;
}

const DEDUPE_MS = 30 * 60_000;
const RECOVERY_WINDOWS = 2;

class AlertEvaluator {
  private readonly states = new Map<string, DiagAlertState>();

  evaluate(
    obs: DiagAlertObservation,
    nowMs = Date.now(),
  ): { notify: boolean; state: DiagAlertState } {
    const key = `${obs.rule}:${obs.surface}:${obs.release}`;
    const prev = this.states.get(key);

    if (obs.firing) {
      const shouldNotify =
        !prev || prev.status === 'resolved' || nowMs - prev.lastFiredAtMs >= DEDUPE_MS;
      const state: DiagAlertState = {
        key,
        rule: obs.rule,
        severity: obs.severity,
        surface: obs.surface,
        release: obs.release,
        status: 'firing',
        lastFiredAtMs: shouldNotify ? nowMs : (prev?.lastFiredAtMs ?? nowMs),
        healthyWindows: 0,
        summary: obs.summary,
      };
      this.states.set(key, state);
      return { notify: shouldNotify, state };
    }

    const healthyWindows = (prev?.healthyWindows ?? 0) + 1;
    const status =
      prev?.status === 'firing' && healthyWindows < RECOVERY_WINDOWS ? 'firing' : 'resolved';
    const state: DiagAlertState = {
      key,
      rule: obs.rule,
      severity: obs.severity,
      surface: obs.surface,
      release: obs.release,
      status,
      lastFiredAtMs: prev?.lastFiredAtMs ?? nowMs,
      healthyWindows,
      summary: obs.summary,
    };
    this.states.set(key, state);
    return { notify: false, state };
  }

  activeAlerts(): DiagAlertState[] {
    return [...this.states.values()].filter((s) => s.status === 'firing');
  }
}

@Injectable()
export class DiagAlertsService extends AlertEvaluator {
  // One bounded aggregate per verified scope and release. Retain no payloads,
  // actor identifiers, form values or exception text in the monitor.
  private readonly windows = new Map<
    string,
    {
      start: number;
      slow: number;
      requests: number;
      previousSlow: boolean;
      missing: boolean;
      failures: Map<string, number>;
      lost: number;
      accepted: number;
      evaluator: AlertEvaluator;
    }
  >();

  observe(
    envelope: ActivityIngestEnvelope,
    receipt: ActivityReceipt,
    elapsedMs: number,
    now = Date.now(),
  ): void {
    const { binding, surface, webBuild: release, batch } = envelope;
    const key = JSON.stringify([binding.tenantId, binding.organizationId, surface, release]);
    let w = this.windows.get(key);
    if (!w) {
      if (this.windows.size >= 256) this.windows.delete(this.windows.keys().next().value!);
      w = {
        start: now,
        slow: 0,
        requests: 0,
        previousSlow: false,
        missing: false,
        failures: new Map(),
        lost: 0,
        accepted: 0,
        evaluator: new AlertEvaluator(),
      };
      this.windows.set(key, w);
    }
    const evaluator = w.evaluator;
    const report = (
      rule: DiagAlertRule,
      summary: string,
      firing: boolean,
      severity: 'warn' | 'critical' = 'warn',
    ) => evaluator.evaluate({ rule, summary, firing, severity, release, surface }, now);
    const windowMs = 300_000;
    if (now - w.start >= windowMs) {
      const slow = now - w.start < 2 * windowMs && w.slow > 0.05 * w.requests;
      report('ingest_latency', 'Slow intake across consecutive windows', w.previousSlow && slow);
      if (!w.missing) report('missing_action', 'Missing Server Action reported', false, 'critical');
      if (![...w.failures.values()].some((count) => count >= 3))
        report('failure_burst', 'Repeated failures on the same route', false);
      if (w.accepted + w.lost >= 100 && w.lost <= (w.accepted + w.lost) * 0.01)
        report('drop_ratio', 'More than 1% of events lost', false);
      w.previousSlow = slow;
      w.start = now;
      w.slow = w.requests = w.accepted = w.lost = 0;
      w.failures.clear();
      w.missing = false;
    }
    w.requests++;
    if (elapsedMs > 150) w.slow++;
    w.accepted += receipt.accepted;
    for (const loss of batch.lost) w.lost += loss.count;
    for (const event of batch.events) {
      if (event.kind === 'error' && event.stage === 'action_missing') w.missing = true;
      if (event.kind === 'error' || event.stage === 'failed' || event.stage === 'failure') {
        const failure = JSON.stringify([event.route, event.kind, event.stage]);
        if (w.failures.size < 128 || w.failures.has(failure))
          w.failures.set(failure, (w.failures.get(failure) ?? 0) + 1);
      }
    }
    const total = w.accepted + w.lost;
    const burst = Array.from(w.failures.values()).some((count) => count >= 3);
    const dropped = total >= 100 && w.lost / total > 0.01;

    if (w.missing)
      report('missing_action', 'Missing Server Action reported', w.missing, 'critical');
    if (burst) report('failure_burst', 'Repeated failures on the same route', burst);
    if (dropped) report('drop_ratio', 'More than 1% of events lost', dropped);
  }

  forScope(tenantId: string, organizationId: string, allowPortal: boolean, now = Date.now()) {
    const alerts: Omit<DiagAlertState, 'key'>[] = [];
    for (const [key, window] of this.windows) {
      if (now - window.start >= 1_800_000) continue;
      const [tenant, org, surface] = JSON.parse(key) as string[];
      if (tenant !== tenantId || org !== organizationId || (surface === 'portal' && !allowPortal))
        continue;
      for (const { key: _key, ...alert } of window.evaluator.activeAlerts()) alerts.push(alert);
    }
    return alerts;
  }
}
