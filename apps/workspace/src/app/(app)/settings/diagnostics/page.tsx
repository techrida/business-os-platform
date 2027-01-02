import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { requireSection } from '../guard';

export const metadata: Metadata = { title: 'Diagnostics · Settings · Business OS' };
export const dynamic = 'force-dynamic';

export default async function DiagnosticsSettingsPage() {
  await requireSection('diagnostics', '/settings/diagnostics');

  return (
    <Page>
      <PageHeader
        title="Testing diagnostics"
        description="Restricted event timeline and policy controls. Requires Founder permission and explicit operator enrollment (DIAG_OPERATOR_SUBS)."
      />
      <Alert tone="info" title="Diagnostics intake is default-off">
        Event queries read from the isolated bos_diag database (UNLOGGED daily partitions, 7-day
        metadata retention, 24-hour value retention). Set DIAG_ACTIVITY_MODE and DIAG_OPERATOR_SUBS
        to activate.
      </Alert>
    </Page>
  );
}
