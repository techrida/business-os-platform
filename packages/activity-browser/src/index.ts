import {
  matchActivityRoute,
  type ActivityKind,
  type ActivitySource,
  type ActivitySurface,
} from '@bos/contracts/constants';

import { installControlCapture } from './capture.js';
import { installErrorCapture } from './errors.js';
import { abandonDirtyFormsOutside, abandonFormElement, installFormCapture, markFormClean } from './forms.js';
import { isExcludedActivityPath, resolveActivityRoute } from './navigation.js';
import { pairedActionFor, rememberActivation } from './pairing.js';
import { ActivityQueue, type ActivityQueueOptions } from './queue.js';
import { parseLeaseResponse, sanitizeDetail, sanitizePolicy } from './safety.js';
import {
  claimTabId,
  randomUuidV4,
  releaseTabId,
  type ActivityEventDraft,
  type ActivityPolicyState,
} from './types.js';

export type { ActivityEventDraft, ActivityPolicyState } from './types.js';
export { ActivityQueue, type ActivityQueueOptions } from './queue.js';
export {
  claimTabId,
  randomUuidV4,
  releaseTabId,
  holdsTabId,
} from './types.js';
export {
  SAFE_DETAIL_KEYS,
  containsSecret,
  isUuidV4,
  parseLeaseResponse,
  parseReceipt,
  safeCode,
  sanitizeDetail,
  sanitizeEventDraft,
  sanitizePolicy,
  scrubString,
} from './safety.js';
export {
  isExcludedActivityPath,
  resolveActivityRoute,
  routeCodeForPathname,
} from './navigation.js';
export { pairedActionFor, rememberActivation } from './pairing.js';
export { abandonFormElement, markFormClean } from './forms.js';

export interface ActivityClientOptions {
  endpoint?: string;
  leaseEndpoint?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface BootstrapOptions {
  surface: ActivitySurface;
  leaseEndpoint?: string;
  fetchImpl?: typeof fetch;
}

export interface RecordFields {
  action?: string | undefined;
  parent?: string | undefined;
  control?: string | undefined;
  source?: ActivitySource | undefined;
  request?: string | undefined;
  form?: string | undefined;
  durationMs?: number | undefined;
  detail?: ActivityEventDraft['detail'];
  route?: string | undefined;
}

const HARD_STOP_REASONS = new Set([
  'lease_expired',
  'unauthorized',
  'schema_rejected',
  'policy_off',
  'policy_invalid',
  'lease_unavailable',
]);

let singleton: ActivityClient | null = null;

export class ActivityClient {
  readonly docId = randomUuidV4();
  readonly queue: ActivityQueue;
  private readonly leaseEndpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  private surface: ActivitySurface | null = null;
  private policy: ActivityPolicyState | null = null;
  private terminated: string | null = null;
  private cleanupFns: Array<() => void> = [];
  private leaseTimer: ReturnType<typeof setTimeout> | null = null;
  private pageReadyTimer: ReturnType<typeof setTimeout> | null = null;
  private leaseInFlight = false;
  private bootstrapInFlight: Promise<boolean> | null = null;
  private stopping = false;
  private rebootstrapUsed = false;
  private documentEmitted = false;
  private lastRoute: string | null = null;
  private lastSearchToken: string | null = null;
  private hiddenFlag = false;
  private tabId: string | null = null;

  constructor(options: ActivityClientOptions = {}) {
    this.leaseEndpoint = options.leaseEndpoint ?? '/telemetry/activity/lease';
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? (() => Date.now());
    this.queue = new ActivityQueue({
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
      tabId: randomUuidV4(),
      docId: this.docId,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.now ? { now: options.now } : {}),
      onPolicyUpdate: (policy) => {
        this.applyPolicyUpdate(policy);
      },
      onStop: (reason) => {
        this.handleQueueStop(reason);
      },
    });
  }

  get active(): boolean {
    return this.hasLease() && !this.isSuppressed();
  }

  get terminationReason(): string | null {
    return this.terminated;
  }

  get currentSurface(): ActivitySurface | null {
    return this.surface;
  }

  get currentPolicy(): ActivityPolicyState | null {
    return this.policy ? { ...this.policy } : null;
  }

  get currentRoute(): string {
    if (typeof window === 'undefined' || !this.surface) return 'unmapped';
    return resolveActivityRoute(this.surface, window.location.pathname).route ?? 'unmapped';
  }

  private hasLease(): boolean {
    return this.policy !== null && this.policy.mode !== 'off' && this.terminated === null;
  }

  private isSuppressed(): boolean {
    if (typeof window === 'undefined' || !this.surface) return false;
    return isExcludedActivityPath(this.surface, window.location.pathname);
  }

  createAction(): string {
    return randomUuidV4();
  }

  /** Fetches the policy lease from the authenticated shell and starts capture when active. */
  async bootstrap(options: BootstrapOptions): Promise<boolean> {
    if (this.surface !== null && this.surface !== options.surface) {
      this.stop('surface_changed');
    }
    if (this.terminated !== null && HARD_STOP_REASONS.has(this.terminated)) return false;
    if (this.hasLease()) return true;
    if (this.bootstrapInFlight) return this.bootstrapInFlight;

    this.surface = options.surface;
    const leaseEndpoint = options.leaseEndpoint ?? this.leaseEndpoint;
    const fetchImpl = options.fetchImpl ?? this.fetchImpl;
    this.bootstrapInFlight = (async () => {
      try {
        const res = await fetchImpl(leaseEndpoint, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
        } as RequestInit);
        if (res.status === 401 || res.status === 403) {
          this.stop('unauthorized', true);
          return false;
        }
        if (!res.ok) {
          this.stop('lease_unavailable', true);
          return false;
        }
        let body: unknown = null;
        try {
          body = await res.json();
        } catch {
          body = null;
        }
        const parsed = parseLeaseResponse(body, options.surface);
        if (parsed.policy === null || parsed.mode === 'off') {
          this.stop('policy_off', true);
          return false;
        }
        return this.start(parsed.policy);
      } catch {
        this.stop('lease_unavailable', true);
        return false;
      } finally {
        this.bootstrapInFlight = null;
      }
    })();
    return this.bootstrapInFlight;
  }

  start(policyInput: ActivityPolicyState): boolean {
    const policy = sanitizePolicy(policyInput);
    if (policy === null) {
      this.stop('policy_invalid', true);
      return false;
    }
    if (this.surface !== null && this.surface !== policy.surface) {
      this.stop('surface_changed', true);
      return false;
    }
    this.surface = policy.surface;
    const nowMs = this.now();
    if (nowMs >= policy.leaseUntilMs || nowMs >= policy.expiresAtMs) {
      this.stop('lease_expired', true);
      return false;
    }
    if (!this.queue.start(policy, nowMs)) {
      this.stop('lease_expired', true);
      return false;
    }
    this.policy = { ...policy };
    this.terminated = null;
    this.attachListeners();
    void claimTabId().then((id) => {
      this.tabId = id;
      if (this.hasLease()) this.queue.setTabId(id);
    });
    this.scheduleLeaseRefresh();

    if (!this.documentEmitted && !this.isSuppressed()) {
      this.documentEmitted = true;
      this.emit({
        route: this.currentRoute,
        kind: 'page',
        stage: 'document',
        detail: {},
      });
    }
    if (typeof window !== 'undefined' && !this.isSuppressed()) {
      this.navigate(window.location.pathname, window.location.search);
    }
    return true;
  }

  stop(reason: string, permanent = true): void {
    const wasStopping = this.stopping;
    this.stopping = true;
    try {
      this.clearTimers();
      this.detachListeners();
      this.policy = null;
      this.terminated = permanent ? reason : null;
      this.queue.stop(reason, permanent);
    } finally {
      this.stopping = wasStopping;
    }
  }

  private handleQueueStop(reason: string): void {
    if (this.stopping) return;
    this.clearTimers();
    this.detachListeners();
    this.policy = null;
    if (reason === 'context_mismatch' && !this.rebootstrapUsed && this.surface !== null) {
      this.rebootstrapUsed = true;
      this.terminated = null;
      void this.bootstrap({ surface: this.surface });
      return;
    }
    this.terminated = reason;
  }

  private applyPolicyUpdate(policy: ActivityPolicyState): void {
    const clean = sanitizePolicy(policy);
    if (clean === null || this.now() >= clean.leaseUntilMs || this.now() >= clean.expiresAtMs) {
      this.stop('lease_expired', true);
      return;
    }
    this.policy = clean;
    this.scheduleLeaseRefresh();
  }

  private clearTimers(): void {
    if (this.leaseTimer !== null) {
      clearTimeout(this.leaseTimer);
      this.leaseTimer = null;
    }
    if (this.pageReadyTimer !== null) {
      clearTimeout(this.pageReadyTimer);
      this.pageReadyTimer = null;
    }
  }

  private scheduleLeaseRefresh(): void {
    if (this.leaseTimer !== null) {
      clearTimeout(this.leaseTimer);
      this.leaseTimer = null;
    }
    if (!this.hasLease() || !this.policy) return;
    if (typeof window === 'undefined') return;
    const now = this.now();
    const remaining = Math.min(this.policy.leaseUntilMs, this.policy.expiresAtMs) - now;
    if (remaining <= 0) {
      this.stop('lease_expired', true);
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      // No keepalive renewal on hidden tabs: only stop when the lease expires.
      this.leaseTimer = setTimeout(() => {
        this.leaseTimer = null;
        this.refreshLease();
      }, remaining + 50);
      return;
    }
    const delay = remaining <= 5_000 ? Math.max(500, remaining - 100) : Math.min(remaining - 5_000, 15_000);
    this.leaseTimer = setTimeout(() => {
      this.leaseTimer = null;
      this.refreshLease();
    }, delay);
  }

  private async refreshLease(): Promise<void> {
    if (!this.hasLease() || !this.policy || this.leaseInFlight) return;
    if (this.now() >= this.policy.leaseUntilMs || this.now() >= this.policy.expiresAtMs) {
      this.stop('lease_expired', true);
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.scheduleLeaseRefresh();
      return;
    }
    this.leaseInFlight = true;
    try {
      const res = await this.fetchImpl(this.leaseEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionAlias: this.policy.sessionAlias,
          ...(this.tabId ? { tab: this.tabId } : {}),
        }),
        credentials: 'same-origin',
        cache: 'no-store',
      } as RequestInit);
      if (res.status === 401 || res.status === 403) {
        this.stop('unauthorized', true);
        return;
      }
      if (!res.ok) {
        this.retryOrExpire();
        return;
      }
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      const parsed = parseLeaseResponse(body, this.surface ?? this.policy.surface);
      if (parsed.policy === null || parsed.mode === 'off') {
        this.stop('policy_off', true);
        return;
      }
      if (parsed.policy.sessionAlias !== this.policy.sessionAlias) {
        this.stop('context_mismatch', true);
        return;
      }
      if (this.now() >= parsed.policy.leaseUntilMs || this.now() >= parsed.policy.expiresAtMs) {
        this.stop('lease_expired', true);
        return;
      }
      this.policy = parsed.policy;
      if (!this.queue.extendLease(parsed.policy.leaseUntilMs, parsed.policy.policy, this.now())) {
        return;
      }
      this.scheduleLeaseRefresh();
    } catch {
      this.retryOrExpire();
    } finally {
      this.leaseInFlight = false;
    }
  }

  private retryOrExpire(): void {
    if (!this.hasLease() || !this.policy) return;
    const remaining = Math.min(this.policy.leaseUntilMs, this.policy.expiresAtMs) - this.now();
    if (remaining <= 0) {
      this.stop('lease_expired', true);
      return;
    }
    if (this.leaseTimer !== null) clearTimeout(this.leaseTimer);
    const delay = Math.min(remaining, 2_000);
    this.leaseTimer = setTimeout(() => {
      this.leaseTimer = null;
      this.refreshLease();
    }, delay);
  }

  /** Called by the provider on path/search commits; excluded routes are never captured. */
  navigate(pathname: string, searchToken = ''): void {
    if (!this.hasLease() || !this.surface) return;
    if (this.pageReadyTimer !== null) {
      clearTimeout(this.pageReadyTimer);
      this.pageReadyTimer = null;
    }
    const resolved = resolveActivityRoute(this.surface, pathname);
    if (resolved.excluded || resolved.route === null) {
      this.lastRoute = null;
      this.lastSearchToken = searchToken;
      abandonDirtyFormsOutside(this, '__excluded__');
      return;
    }
    const route = resolved.route;
    const sameRoute = this.lastRoute === route;
    if (sameRoute && this.lastSearchToken === searchToken) return;
    const searchChanged = sameRoute && this.lastSearchToken !== searchToken;
    this.lastRoute = route;
    this.lastSearchToken = searchToken;
    abandonDirtyFormsOutside(this, route);
    this.emit({
      route,
      kind: 'page',
      stage: 'commit',
      detail: searchChanged ? { search: true, changed: true } : {},
    });
    if (typeof window === 'undefined') return;
    const finish = () => {
      this.pageReadyTimer = null;
      if (!this.active) return;
      if (typeof window !== 'undefined' && this.surface) {
        const current = resolveActivityRoute(this.surface, window.location.pathname);
        if (current.excluded || current.route !== route) return;
      }
      this.emit({ route, kind: 'page', stage: 'ready', detail: {} });
      this.emit({
        route,
        kind: 'result',
        stage: 'visible',
        detail: { visible: true },
      });
    };
    if (typeof requestAnimationFrame === 'function') {
      this.pageReadyTimer = setTimeout(() => {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(finish);
        } else {
          finish();
        }
      }, 0);
    } else {
      this.pageReadyTimer = setTimeout(finish, 0);
    }
  }

  beginAction(
    control: string,
    source: ActivitySource = 'pointer',
    detail?: ActivityEventDraft['detail'],
  ): string | null {
    if (!this.active) return null;
    const action = this.createAction();
    return this.enqueueDraft({
      route: this.currentRoute,
      kind: 'control',
      stage: 'activate',
      action,
      control,
      source,
      ...(detail ? { detail: sanitizeDetail(detail).detail } : {}),
    }) === null
      ? null
      : action;
  }

  emit(draft: ActivityEventDraft): string | null {
    if (!this.active) return null;
    if (this.isSuppressed()) return null;
    return this.enqueueDraft(draft);
  }

  private enqueueDraft(draft: ActivityEventDraft): string | null {
    return this.queue.enqueue(draft);
  }

  /** Emits a kind/stage event with a fresh (or supplied) action UUID; returns that UUID when queued. */
  record(kind: ActivityKind, stage: string, fields: RecordFields = {}): string | null {
    if (!this.active) return null;
    if (this.isSuppressed()) return null;
    const action = fields.action ?? this.createAction();
    const route = fields.route ?? this.currentRoute;
    const cleanDetail = fields.detail ? sanitizeDetail(fields.detail).detail : {};
    const draft: ActivityEventDraft = {
      route,
      kind,
      stage,
      action,
      ...(fields.parent !== undefined ? { parent: fields.parent } : {}),
      ...(fields.control !== undefined ? { control: fields.control } : {}),
      ...(fields.source !== undefined ? { source: fields.source } : {}),
      ...(fields.request !== undefined ? { request: fields.request } : {}),
      ...(fields.form !== undefined ? { form: fields.form } : {}),
      ...(fields.durationMs !== undefined ? { durationMs: fields.durationMs } : {}),
      detail: cleanDetail,
    };
    return this.enqueueDraft(draft) === null ? null : action;
  }

  finish(
    action: string | null | undefined,
    stage: 'success' | 'failure' | 'unknown' | 'visible',
    detail?: ActivityEventDraft['detail'],
  ): void {
    if (!this.active) return;
    this.emit({
      route: this.currentRoute,
      kind: 'result',
      stage,
      ...(action ? { action } : {}),
      ...(detail ? { detail: sanitizeDetail(detail).detail } : {}),
    });
  }

  flush(reason = 'manual'): Promise<void> {
    return this.queue.flush(reason);
  }

  private attachListeners(): void {
    if (typeof window === 'undefined' || this.cleanupFns.length > 0) return;
    const cleanups: Array<() => void> = [
      installControlCapture(this),
      installFormCapture(this),
      installErrorCapture(this),
    ];
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        this.hiddenFlag = true;
        if (this.active) {
          this.emit({ route: this.currentRoute, kind: 'page', stage: 'hidden', detail: {} });
        }
        void this.queue.flush('hidden');
        this.scheduleLeaseRefresh();
      } else {
        if (!this.hasLease()) return;
        if (this.policy && this.now() >= Math.min(this.policy.leaseUntilMs, this.policy.expiresAtMs)) {
          this.stop('lease_expired', true);
          return;
        }
        if (this.hiddenFlag) {
          this.hiddenFlag = false;
          if (this.active) {
            this.emit({ route: this.currentRoute, kind: 'page', stage: 'restore', detail: {} });
          }
        }
        this.scheduleLeaseRefresh();
      }
    };
    const onPageHide = () => {
      void this.queue.flush('pagehide');
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    cleanups.push(() => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    });
    this.cleanupFns = cleanups;
  }

  private detachListeners(): void {
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns = [];
  }
}

export function getActivityClient(): ActivityClient {
  if (!singleton) singleton = new ActivityClient();
  return singleton;
}

/** Tests only: forget the singleton and release any held tab lock. */
export function __resetActivityClientForTests(): void {
  singleton?.stop('test_reset', false);
  releaseTabId();
  singleton = null;
}

export { matchActivityRoute };
