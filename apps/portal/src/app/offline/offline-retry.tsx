'use client';

import { useEffect, type ReactElement } from 'react';

import { Button } from '@/components/ui/button';

/** Reloads the page the person asked for (the address bar still shows it) now, or when the connection is back. */
export function OfflineRetry({
  reload = () => window.location.reload(),
}: {
  reload?: () => void;
}): ReactElement {
  useEffect(() => {
    window.addEventListener('online', reload);
    return () => window.removeEventListener('online', reload);
  }, [reload]);
  return (
    <Button type="button" onClick={() => reload()}>
      Retry
    </Button>
  );
}
