'use client';

import { SessionUnavailableNotice } from '@/components/shell/session-unavailable-notice';
import { StaleDeploymentRecovery } from '@/components/shell/stale-deployment-recovery';
import { isSessionUnavailable } from '@/lib/session-unavailable';
import { isStaleDeploymentError } from '@/lib/stale-deployment';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Page, PageHeader } from '@/components/ui/page';

/** Last-resort boundary for one sales order: say what happened, offer a retry. */
export default function SalesOrderError({
  error,
  reset,
  retry,
}: {
  error: unknown;
  reset: () => void;
  retry: () => void;
}) {
  if (isSessionUnavailable(error)) return <SessionUnavailableNotice retry={retry} />;
  if (isStaleDeploymentError(error)) return <StaleDeploymentRecovery />;
  return (
    <Page width="narrow">
      <PageHeader title="Sales order" />
      <Alert
        tone="error"
        role="alert"
        title="This sales order did not open"
        actions={<Button onClick={reset}>Try again</Button>}
      >
        Something went wrong on our side. Nothing was changed. Try again in a moment.
      </Alert>
    </Page>
  );
}
