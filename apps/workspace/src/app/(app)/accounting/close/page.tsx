import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

export const metadata: Metadata = { title: 'Close checklist · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/accounting/close';

export default async function CloseRedirectPage() {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canRead = can('gl.period.close') || can('gl.report.read');
  if (!canRead) {
    return (
      <HubLayout entryId="finance.period-close" title="Close checklist" activeHref={PATH} can={can}>
        <Alert tone="info" role="alert" title="Your roles do not include the close checklist." />
      </HubLayout>
    );
  }
  const years = await listFiscalYears(session);
  const first = years
    .flatMap((year) => year.periods)
    .filter((period) => period.status !== 'hard_closed')
    .sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  if (first) redirect(`/accounting/periods/${first.id}/close`);
  return (
    <HubLayout entryId="finance.period-close" title="Close checklist" activeHref={PATH} can={can}>
      <EmptyState title="No period to close yet." />
    </HubLayout>
  );
}
