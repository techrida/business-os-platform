import Link from 'next/link';

import type { GlBooksState } from '@bos/contracts';
import { Alert } from './alert';
import { NotReviewedBanner } from './not-reviewed-banner';

export interface BooksBannerProps {
  state: GlBooksState;
  unpostedEvents: number;
  reviewed: boolean;
}

export function BooksBanner({ state, unpostedEvents, reviewed }: BooksBannerProps) {
  if (state === 'live' && unpostedEvents === 0 && reviewed) return null;
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {state === 'trial' ? (
        <Alert tone="warning">The books are in trial. Figures can still change.</Alert>
      ) : null}
      {unpostedEvents > 0 ? (
        <Alert tone="warning">
          {unpostedEvents} documents are not in the books yet.
          <br />
          <Link href="/accounting/exceptions">Posting exceptions</Link>
        </Alert>
      ) : null}
      <NotReviewedBanner reviewed={reviewed} />
    </div>
  );
}
