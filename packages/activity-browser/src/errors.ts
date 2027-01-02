import { containsSecret } from './safety.js';
import type { ActivityClient } from './index.js';

const ACTION_MISSING_RE = /(?:failed to find server action|unrecognizedactionerror|older or newer deployment|was not found on the server)/i;

export function classifyErrorText(message: string): 'stale_deployment_action_missing' | 'exception' | null {
  if (typeof message !== 'string' || message.length === 0) return null;
  if (containsSecret(message)) return null;
  return ACTION_MISSING_RE.test(message) ? 'stale_deployment_action_missing' : 'exception';
}

/**
 * Installs passive error capture. Only bounded classifications and numeric locations are emitted:
 * raw messages, stacks and arbitrary reason payloads never leave the browser.
 */
export function installErrorCapture(client: ActivityClient): () => void {
  if (typeof window === 'undefined') return () => undefined;

  const onError = (event: ErrorEvent) => {
    if (!client.active) return;
    const message = typeof event.message === 'string' ? event.message : '';
    const classification = classifyErrorText(message);
    if (classification === null) return;
    const stale = classification === 'stale_deployment_action_missing';
    client.emit({
      route: client.currentRoute,
      kind: 'error',
      stage: stale ? 'action_missing' : 'exception',
      detail: {
        classification,
        ...(Number.isFinite(event.lineno) ? { lineno: event.lineno } : {}),
        ...(Number.isFinite(event.colno) ? { colno: event.colno } : {}),
      },
    });
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    if (!client.active) return;
    const reason = event.reason as { name?: unknown; message?: unknown } | null | undefined;
    const message =
      reason && typeof reason === 'object' && typeof reason.message === 'string' ? reason.message : '';
    const name = reason && typeof reason === 'object' && typeof reason.name === 'string' ? reason.name : '';
    const stale =
      name === 'UnrecognizedActionError' || classifyErrorText(message) === 'stale_deployment_action_missing';
    client.emit({
      route: client.currentRoute,
      kind: 'error',
      stage: stale ? 'action_missing' : 'rejection',
      detail: { classification: stale ? 'stale_deployment_action_missing' : 'unhandled_rejection' },
    });
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}
