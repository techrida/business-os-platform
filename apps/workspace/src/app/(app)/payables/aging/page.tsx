import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { getPayablesAging } from '@/lib/api-payables-aging';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';

import { agingFilters } from '../_lib/payables-aging';
import { ReportFilters } from '../_lib/report-filters';
import { PayablesAgingTable } from './payables-aging-table';

export const metadata: Metadata = { title: 'Payables aging · Business OS' };
export const dynamic = 'force-dynamic';

export default async function PayablesAgingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession('/payables/aging');
  const can = await getPermissionCheck(session);
  const hub = (children: ReactNode, actions?: ReactNode) => (
    <HubLayout
      entryId="core.payments"
      title="Payables aging"
      activeHref="/payables/aging"
      can={can}
      actions={actions}
    >
      {children}
    </HubLayout>
  );
  const denied = (
    <Alert tone="info" role="alert" title="Your roles do not include payables aging">
      Payables aging is for the finance team. Ask an administrator if you need access.
    </Alert>
  );
  if (!can('ap.read')) return hub(denied);
  const filters = agingFilters(await searchParams);
  const numberSystemsRead = getNumberSystems();
  let report;
  try {
    report = await getPayablesAging(session, filters);
  } catch (e) {
    const f = failureOf(e);
    return hub(
      f.status === 403 ? (
        denied
      ) : (
        <Alert
          tone="error"
          role="alert"
          title="The aging report did not load"
          actions={<Link href="/payables/aging">Reload the aging report</Link>}
        >
          {f.message}
        </Alert>
      ),
    );
  }
  const numberSystems = await numberSystemsRead;
  const query = new URLSearchParams(
    Object.entries(filters).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
  return hub(
    <>
      <ReportFilters
        dates={[{ name: 'asOf', label: 'As of (AD)', value: filters.asOf ?? report.asOf }]}
        currency={filters.currency ?? ''}
        preserve={{ vendorId: filters.vendorId, projectId: filters.projectId }}
      />
      {report.rows.length === 0 ? (
        <EmptyState icon="banknote" title="Nothing is owed to vendors.">
          Nothing was open on <time>{when(report.asOf, 'date')}</time>. A bill appears here once it
          is approved and not fully paid.
        </EmptyState>
      ) : (
        <PayablesAgingTable report={report} numberSystems={numberSystems} />
      )}
    </>,
    <LinkButton variant="secondary" href={`/payables/aging/export?${query}`}>
      Export CSV
    </LinkButton>,
  );
}
