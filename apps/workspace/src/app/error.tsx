'use client';

import { PAGE_ERROR_ROUTE_MAX } from '@bos/contracts/constants';
import { useEffect, useState } from 'react';

import { SessionUnavailableNotice } from '@/components/shell/session-unavailable-notice';
import { NoticeCard } from '@/components/shell/notice-card';
import { Button } from '@/components/ui/button';
import { CenteredPage } from '@/components/ui/centered-page';
import { digestOf, reportPageError } from '@/components/page-error-report';
import { isSessionUnavailable } from '@/lib/session-unavailable';

/**
 * Boundary for everything under the root layout, including the `(app)` layout's own session
 * check (a segment's error.tsx never wraps its own layout). A session store outage gets its own
 * retryable notice, never a redirect to login; anything else gets a plain retry. A crash shows a
 * reference and reports it (reference, digest, path; never the message) so support can find the API log line.
 */
export default function RootError({ error, retry }: { error: unknown; retry: () => void }) {
  const [reference, setReference] = useState<string | null>(null);
  const sessionUnavailable = isSessionUnavailable(error);
  useEffect(() => {
    if (sessionUnavailable) return;
    const id = crypto.randomUUID();
    // The reference can only be made in the browser, so it is set once after mount; the server render shows none.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReference(id);
    reportPageError({
      correlationId: id,
      digest: digestOf(error),
      route: window.location.pathname.slice(0, PAGE_ERROR_ROUTE_MAX),
    });
  }, [error, sessionUnavailable]);

  if (sessionUnavailable) return <SessionUnavailableNotice retry={retry} />;
  return (
    <CenteredPage>
      <NoticeCard
        title="This page did not open"
        actions={<Button onClick={() => retry()}>Try again</Button>}
      >
        <p role="alert">Something went wrong on our side. Try again in a moment.</p>
        {reference !== null ? <p>Reference: {reference}</p> : null}
      </NoticeCard>
    </CenteredPage>
  );
}
