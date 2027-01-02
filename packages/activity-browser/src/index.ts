import { matchActivityRoute } from '@bos/contracts/constants';

import { ActivityQueue } from './queue.js';
import { claimTabId, randomUuidV4, type ActivityEventDraft, type ActivityPolicyState } from './types.js';

export type { ActivityEventDraft, ActivityPolicyState } from './types.js';
export { ActivityQueue, type ActivityQueueOptions } from './queue.js';
export { claimTabId, randomUuidV4 } from './types.js';

let singleton: ActivityClient | null = null;

export class ActivityClient {
  readonly docId = randomUuidV4();
  readonly queue: ActivityQueue;
  private policy: ActivityPolicyState | null = null;
  private cleanupFns: Array<() => void> = [];

  constructor() {
    this.queue = new ActivityQueue({
      tabId: randomUuidV4(),
      docId: this.docId,
      onPolicyUpdate: (p) => {
        this.policy = p;
      },
      onStop: () => {
        this.detachListeners();
        this.policy = null;
      },
    });
  }

  get active(): boolean {
    return this.policy !== null && this.policy.mode !== 'off';
  }

  get currentRoute(): string {
    if (typeof window === 'undefined' || !this.policy) return 'unknown';
    return matchActivityRoute(this.policy.surface, window.location.pathname) ?? 'unmapped';
  }

  start(policy: ActivityPolicyState): void {
    if (policy.mode === 'off') {
      this.stop('policy_off');
      return;
    }
    this.policy = { ...policy };
    this.queue.start(policy);
    void claimTabId().then((id) => this.queue.setTabId(id));
    this.attachListeners();
    this.emit({ route: this.currentRoute, kind: 'page', stage: 'document' });
  }

  stop(reason: string): void {
    this.detachListeners();
    this.queue.stop(reason);
    this.policy = null;
  }

  beginAction(control: string, source: ActivityEventDraft['source'] = 'pointer', detail?: ActivityEventDraft['detail']): string | null {
    if (!this.active) return null;
    const action = randomUuidV4();
    this.queue.enqueue({
      route: this.currentRoute,
      kind: 'control',
      stage: 'activate',
      action,
      control,
      source,
      ...(detail ? { detail } : {}),
    });
    return action;
  }

  emit(draft: ActivityEventDraft): void {
    if (!this.active) return;
    this.queue.enqueue(draft);
  }

  finish(
    action: string | null | undefined,
    stage: 'success' | 'failure' | 'unknown' | 'visible',
    detail?: ActivityEventDraft['detail'],
  ): void {
    if (!this.active) return;
    this.queue.enqueue({
      route: this.currentRoute,
      kind: 'result',
      stage,
      ...(action ? { action } : {}),
      ...(detail ? { detail } : {}),
    });
  }

  flush(reason = 'manual'): Promise<void> {
    return this.queue.flush(reason);
  }

  private attachListeners(): void {
    if (typeof window === 'undefined' || this.cleanupFns.length > 0) return;

    const onClick = (ev: MouseEvent) => {
      if (!this.active) return;
      const path = ev.composedPath?.() ?? [];
      for (const el of path) {
        if (el instanceof HTMLElement && el.dataset['activity']) {
          const source =
            ev.detail === 0 ? 'keyboard' : 'pointer';
          this.beginAction(el.dataset['activity'], source);
          break;
        }
      }
    };

    const onError = (ev: ErrorEvent) => {
      if (!this.active) return;
      const msg = typeof ev.message === 'string' ? ev.message : '';
      const actionMissing = /Failed to find Server Action/i.test(msg);
      this.emit({
        route: this.currentRoute,
        kind: 'error',
        stage: actionMissing ? 'action_missing' : 'exception',
        detail: {
          lineno: ev.lineno ?? 0,
          colno: ev.colno ?? 0,
          ...(actionMissing ? { classification: 'stale_deployment_action_missing' } : {}),
        },
      });
    };

    const onRejection = (ev: PromiseRejectionEvent) => {
      if (!this.active) return;
      const reason = ev.reason instanceof Error ? ev.reason.message : '';
      const actionMissing = /Failed to find Server Action/i.test(reason);
      this.emit({
        route: this.currentRoute,
        kind: 'error',
        stage: actionMissing ? 'action_missing' : 'rejection',
        detail: actionMissing ? { classification: 'stale_deployment_action_missing' } : {},
      });
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void this.queue.flush('hidden');
      }
    };

    const onPageHide = () => {
      void this.queue.flush('pagehide');
    };

    document.addEventListener('click', onClick, { capture: true, passive: true });
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);

    this.cleanupFns = [
      () => document.removeEventListener('click', onClick, { capture: true }),
      () => window.removeEventListener('error', onError),
      () => window.removeEventListener('unhandledrejection', onRejection),
      () => document.removeEventListener('visibilitychange', onVisibility),
      () => window.removeEventListener('pagehide', onPageHide),
    ];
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
