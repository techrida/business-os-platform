import * as navigation from 'next/navigation';

const UNRECOGNIZED_ACTION_NAME = 'UnrecognizedActionError';
const STALE_MESSAGE_MARKERS = [
  'failed-to-find-server-action',
  'older or newer deployment',
] as const;

/**
 * True when an action call could not run because the browser tab came from a different deployment
 * than the server: Next.js reports a missing Server Action with `x-nextjs-action-not-found` and the
 * client throws `UnrecognizedActionError`. Also matches the same error shape if a boundary or a test
 * receives a plain object copy.
 */
export function isStaleDeploymentError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const helper = (
    navigation as {
      unstable_isUnrecognizedActionError?: (value: unknown) => boolean;
    }
  ).unstable_isUnrecognizedActionError;
  if (typeof helper === 'function' && helper(error)) return true;
  const candidate = error as { name?: unknown; message?: unknown };
  if (candidate.name === UNRECOGNIZED_ACTION_NAME) return true;
  const { message } = candidate;
  return (
    typeof message === 'string' &&
    (STALE_MESSAGE_MARKERS.some((marker) => message.includes(marker)) ||
      (message.includes('Server Action') && message.includes('was not found on the server')))
  );
}
