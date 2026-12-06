import type { RfqComparisonView } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getRfqComparison } from '@/lib/api-rfq-comparison';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';

import { rfqFailure } from '../../_lib/failure';
import { CompareCards } from './_components/compare-cards';
import { CompareLines } from './_components/compare-lines';
import css from './compare.module.css';

export const metadata: Metadata = { title: 'Compare lines · Business OS' };
export const dynamic = 'force-dynamic';

/** Every line of the RFQ's purchase request side by side per vendor, with the totals and terms below. */
export default async function CompareLinesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/procurement/rfqs/${id}/compare`);
  // Started before the comparison read and awaited after it, so the two run together.
  const numberSystemsRead = getNumberSystems();
  const back = `/procurement/rfqs/${encodeURIComponent(id)}`;
  const crumbs = (rfqLabel: string) => (
    <Breadcrumb
      items={[
        { label: 'Requests for quotation', href: '/procurement/rfqs' },
        { label: rfqLabel, href: back },
        { label: 'Compare lines' },
      ]}
    />
  );

  let view: RfqComparisonView;
  try {
    view = await getRfqComparison(session, id);
  } catch (err) {
    const f = rfqFailure(err, 'load');
    if (f.status === 404) notFound();
    return (
      <Page>
        {crumbs('RFQ')}
        <PageHeader title="Compare lines" />
        <Alert
          tone={f.status === 403 ? 'info' : 'error'}
          role="alert"
          title={
            f.status === 403 ? 'Your roles do not include sourcing' : 'The comparison did not load'
          }
          actions={f.status !== 403 ? <Link href={`${back}/compare`}>Try again</Link> : null}
        >
          {f.message}
        </Alert>
      </Page>
    );
  }

  const numberSystems = await numberSystemsRead;
  const backButton = (
    <LinkButton href={back} variant="secondary">
      Back to the RFQ
    </LinkButton>
  );
  return (
    <Page>
      {crumbs(view.rfqNumber)}
      <PageHeader
        title="Compare lines"
        description={`${view.rfqNumber}. Amounts in NPR before tax, at each quotation's exchange rate.`}
        actions={backButton}
      />
      {view.vendors.length === 0 ? (
        <EmptyState title="No quotations to compare yet" action={backButton}>
          Record a quotation on the RFQ first.
        </EmptyState>
      ) : (
        <>
          <div className={css.wide}>
            <CompareLines view={view} numberSystems={numberSystems} />
          </div>
          <div className={css.narrow}>
            <CompareCards view={view} numberSystems={numberSystems} />
          </div>
        </>
      )}
    </Page>
  );
}
