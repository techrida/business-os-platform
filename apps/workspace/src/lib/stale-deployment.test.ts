import { unstable_isUnrecognizedActionError } from 'next/navigation';
import { describe, expect, it } from 'vitest';

import { SessionUnavailableError } from '@/lib/session-unavailable';

import { isStaleDeploymentError } from './stale-deployment';

describe('stale deployment detection', () => {
  it('recognises the installed Next.js missing Server Action error through its helper', async () => {
    const { UnrecognizedActionError } =
      await import('next/dist/client/components/unrecognized-action-error');
    const error = new UnrecognizedActionError(
      'Server Action "abc" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action',
    );
    expect(unstable_isUnrecognizedActionError(error)).toBe(true);
    expect(isStaleDeploymentError(error)).toBe(true);
  });

  it('recognises the same error shape when a boundary receives a copy', () => {
    expect(
      isStaleDeploymentError({
        name: 'UnrecognizedActionError',
        message: 'Server Action "abc" was not found on the server.',
      }),
    ).toBe(true);
    expect(
      isStaleDeploymentError(new Error('Server Action "xyz" was not found on the server.')),
    ).toBe(true);
    expect(isStaleDeploymentError(new Error('older or newer deployment'))).toBe(true);
  });

  it('leaves normal, session and non-object errors alone', () => {
    expect(isStaleDeploymentError(new Error('Something went wrong'))).toBe(false);
    expect(isStaleDeploymentError(new Error('Record 42 was not found on the server'))).toBe(false);
    expect(isStaleDeploymentError(new SessionUnavailableError())).toBe(false);
    expect(isStaleDeploymentError({ digest: 'BOS_SESSION_UNAVAILABLE' })).toBe(false);
    expect(isStaleDeploymentError(null)).toBe(false);
    expect(isStaleDeploymentError('Server Action was not found on the server')).toBe(false);
  });
});
