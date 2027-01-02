'use client';

import { SessionUnavailableNotice } from '@/components/shell/session-unavailable-notice';
import { StaleDeploymentRecovery } from '@/components/shell/stale-deployment-recovery';
import { isSessionUnavailable } from '@/lib/session-unavailable';
import { isStaleDeploymentError } from '@/lib/stale-deployment';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Page, PageHeader } from '@/components/ui/page';

/** Last-resort boundary for the builder page: say what happened, offer a retry. */
export default function EditQuotationError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  if (isSessionUnavailable(error)) return <SessionUnavailableNotice retry={retry} />;
  if (isStaleDeploymentError(error)) return <StaleDeploymentRecovery />;
  return (
    <Page width="narrow">
      <PageHeader title="Edit quotation" />
      <Alert
        tone="error"
        role="alert"
        title="The quotation builder did not open"
        actions={<Button onClick={retry}>Try again</Button>}
      >
        Something went wrong on our side. Nothing was saved. Try again in a moment.
      </Alert>
    </Page>
  );
}
