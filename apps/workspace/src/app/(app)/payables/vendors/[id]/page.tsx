import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getVendorStatement } from '@/lib/api-payables-aging';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';

import styles from '../../payables.module.css';
import { defaultStatementPeriod } from '../../_lib/payables-aging';
import { VendorStatement } from './vendor-statement';

export const metadata: Metadata = { title: 'Vendor statement · Business OS' };
export const dynamic = 'force-dynamic';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const single = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

export default async function VendorStatementPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string | string[]; to?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const query = await searchParams;
  const session = await requireStaffSession(`/payables/vendors/${id}`);
  const can = await getPermissionCheck(session);
  const numberSystemsRead = getNumberSystems();

  // The chosen period, when both ends are dates and in order; else the 90 days up to Kathmandu today.
  const from = single(query.from);
  const to = single(query.to);
  const period =
    from !== undefined && to !== undefined && DATE.test(from) && DATE.test(to) && from <= to
      ? { from, to }
      : defaultStatementPeriod(kathmanduDateString(new Date()));

  const here = `/payables/vendors/${id}`;
  const page = (children: ReactNode, actions?: ReactNode) => (
    <Page>
      <Breadcrumb
        items={[
          { label: 'Payables aging', href: '/payables/aging' },
          { label: 'Vendor statement' },
        ]}
      />
      <PageHeader title="Vendor statement" actions={actions} />
      {children}
    </Page>
  );

  const periodForm = (
    <form noValidate method="get" action={here} className={styles.filter}>
      <Field label="From (AD)">
        {(control) => <DatePicker name="from" defaultValue={period.from} {...control} />}
      </Field>
      <Field label="To (AD)">
        {(control) => <DatePicker name="to" defaultValue={period.to} {...control} />}
      </Field>
      <Button type="submit" variant="secondary">
        Show statement
      </Button>
    </form>
  );

  if (!can('ap.read'))
    return page(
      <Alert tone="info" role="alert">
        Your roles do not include payables aging.
      </Alert>,
    );

  let statements: Awaited<ReturnType<typeof getVendorStatement>>;
  try {
    statements = await getVendorStatement(session, id, period);
  } catch (err) {
    const failure = failureOf(err);
    if (failure.status === 403)
      return page(
        <Alert tone="info" role="alert">
          Your roles do not include payables aging.
        </Alert>,
      );
    if (failure.status === 404)
      return page(
        <Alert tone="info" role="alert">
          This vendor was not found in this entity.
        </Alert>,
        <LinkButton variant="secondary" href="/payables/aging">
          Back to payables aging
        </LinkButton>,
      );
    return page(
      <Alert tone="error" role="alert" title="The statement did not load">
        {failure.message}
      </Alert>,
    );
  }

  const numberSystems = await numberSystemsRead;
  const exportHref = `${here}/export?${new URLSearchParams({ from: period.from, to: period.to }).toString()}`;
  return page(
    <>
      {periodForm}
      {statements.length === 0 ? (
        <EmptyState icon="receipt" title="No bills or payments for this vendor.">
          Nothing was recorded for this vendor up to the end of this period.
        </EmptyState>
      ) : (
        <VendorStatement statements={statements} numberSystems={numberSystems} />
      )}
      <p>
        <Link href="/payables/aging">Back to payables aging</Link>
      </p>
    </>,
    <LinkButton variant="secondary" href={exportHref}>
      Export CSV
    </LinkButton>,
  );
}
