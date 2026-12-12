import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, Breadcrumb, PageHeader } from '@/components/ui/page';
import { getVendorStatement } from '@/lib/api-payables-aging';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';

import { defaultStatementPeriod, isReportDate } from '../../_lib/payables-aging';
import { ReportFilters } from '../../_lib/report-filters';
import { VendorStatement } from './vendor-statement';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Vendor statement · Business OS' };
export default async function VendorStatementPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string | string[]; to?: string | string[] }>;
}) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/payables/vendors/${id}`);
  const can = await getPermissionCheck(session);
  const frame = (body: React.ReactNode, actions?: React.ReactNode) => (
    <Page>
      <Breadcrumb
        items={[
          { label: 'Payables aging', href: '/payables/aging' },
          { label: 'Vendor statement' },
        ]}
      />
      <PageHeader title="Vendor statement" actions={actions} />
      {body}
    </Page>
  );
  const denied = (
    <Alert tone="info" role="alert">
      Your roles do not include payables aging.
    </Alert>
  );
  if (!can('ap.read')) return frame(denied);
  const numberSystemsRead = getNumberSystems();
  const p = await searchParams;
  const def = defaultStatementPeriod(kathmanduDateString(new Date()));
  const from = isReportDate(p.from) ? p.from : def.from;
  const to = isReportDate(p.to) ? p.to : def.to;
  const period = from <= to ? { from, to } : def;
  let statements;
  try {
    statements = await getVendorStatement(session, id, period);
  } catch (e) {
    const f = failureOf(e);
    return frame(
      f.status === 403 ? (
        denied
      ) : f.status === 404 ? (
        <Alert tone="info" role="alert">
          This vendor was not found in this entity.
        </Alert>
      ) : (
        <Alert tone="error" role="alert" title="The statement did not load">
          {f.message}
        </Alert>
      ),
    );
  }
  const numberSystems = await numberSystemsRead;
  return frame(
    <>
      <ReportFilters
        dates={[
          { name: 'from', label: 'From (AD)', value: period.from },
          { name: 'to', label: 'To (AD)', value: period.to },
        ]}
      />
      {statements.length === 0 ? (
        <EmptyState icon="receipt" title="No bills or payments for this vendor.">
          Nothing was recorded for this vendor up to the end of this period.
        </EmptyState>
      ) : (
        <VendorStatement statements={statements} numberSystems={numberSystems} />
      )}
    </>,
    <LinkButton
      variant="secondary"
      href={`/payables/vendors/${id}/export?${new URLSearchParams(period)}`}
    >
      Export CSV
    </LinkButton>,
  );
}
