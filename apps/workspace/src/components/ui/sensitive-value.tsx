'use client';

import { usePathname } from 'next/navigation';
import { useState } from 'react';

import { stepUpLoginUrl } from '@/lib/step-up';

import { Button } from './button';

export interface SensitiveValueProps {
  /** What is hidden, for example `Bank account number`. */
  label: string;
  /** Shown while hidden, for example `•••• 4321`. */
  masked: string;
  /** Fetches the full value. Resolves `{ value }`, or `{ stepUp: true }` when the server asked for a fresh sign-in. */
  reveal: () => Promise<{ value: string } | { stepUp: true }>;
}

/**
 * A masked number with a Show button. The full value lives only in this component's state: never in the URL, in
 * storage or in a log. A stale sign-in offers the fresh sign-in, which comes back to this page.
 */
export function SensitiveValue({ label, masked, reveal }: SensitiveValueProps): React.JSX.Element {
  const pathname = usePathname();
  const [shown, setShown] = useState<string | null>(null);
  const [stepUp, setStepUp] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);

  async function onShow() {
    setPending(true);
    setStepUp(false);
    setFailed(false);
    try {
      const result = await reveal();
      if ('stepUp' in result) setStepUp(true);
      else setShown(result.value);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <span>
      <span aria-label={label}>{shown ?? masked}</span>{' '}
      {shown === null ? (
        <Button
          variant="tertiary"
          size="small"
          disabled={pending}
          aria-label={`Show ${label}`}
          onClick={() => void onShow()}
        >
          Show
        </Button>
      ) : (
        <Button
          variant="tertiary"
          size="small"
          aria-label={`Hide ${label}`}
          onClick={() => setShown(null)}
        >
          Hide
        </Button>
      )}
      {stepUp ? (
        // A plain anchor: the target is a route handler.
        <a href={stepUpLoginUrl(pathname)}>Sign in again to see this.</a>
      ) : null}
      {failed ? <span role="alert">Could not show this. Try again.</span> : null}
    </span>
  );
}
