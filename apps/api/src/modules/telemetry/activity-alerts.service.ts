// Internal-only diagnostics alert evaluator.
// Deliberately isolated from AlertsService.raise and Discord webhooks:
// no external notification is ever sent without separate explicit authorization.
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

@Injectable()
export class DiagAlertsService {
  private readonly states = new Map<string, DiagAlertState>();

  evaluate(obs: DiagAlertObservation, nowMs = Date.now()): { notify: boolean; state: DiagAlertState } {
    const key = `${obs.rule}:${obs.surface}:${obs.release}`;
    const prev = this.states.get(key);

    if (obs.firing) {
      const shouldNotify = !prev || prev.status === 'resolved' || nowMs - prev.lastFiredAtMs >= DEDUPE_MS;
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
    const status = prev?.status === 'firing' && healthyWindows < RECOVERY_WINDOWS ? 'firing' : 'resolved';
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
