import type { ReportResult } from '@bos/contracts';
import type { Metadata } from 'next';

import { ownerFilterNames } from '@/components/p2/crm/crm-api';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { failureOf } from '@/lib/api-kernel';
import { getReport } from '@/lib/api-reports';
import { requireStaffSession } from '@/lib/bff';
import { loadEnabledCurrencies } from '@/lib/enabled-currencies.server';
import { getGrants, hasGrant } from '@/lib/grants';
import { hrefWith } from '@/lib/list-params';

import styles from '../_components/reports.module.css';
import { ApprovalAgingSection } from './_components/approval-aging-section';
import { QuotationsExpiringSection } from './_components/quotations-expiring-section';
import { exportHref } from './_lib/export-href';
import { PipelineSection } from './_components/pipeline-section';
import { QuotationsSection } from './_components/quotations-section';
import { ReportFilters } from './_components/report-filters';
import { parseDashboardParams } from './_lib/filters';

export const metadata: Metadata = { title: 'Commercial dashboard · Business OS' };
export const dynamic = 'force-dynamic';

const HERE = '/reports/commercial';
const TITLE = 'Commercial dashboard';

type Section = { result: ReportResult; problem: null } | { result: null; problem: string };

function settle(promise: Promise<ReportResult>): Promise<Section> {
  return promise.then(
    (result) => ({ result, problem: null }),
    (err: unknown) => ({ result: null, problem: failureOf(err).message }),
  );
}

export default async function CommercialDashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession(HERE);
  const grants = await getGrants(session);
  if (!hasGrant(grants, 'reports.commercial.read')) {
    return (
      <Page>
        <PageHeader title={TITLE} />
        <Alert
          tone="info"
          role="alert"
          title="You do not have access to the commercial dashboard."
        />
      </Page>
    );
  }

  const raw = await searchParams;
  const { filters, pipelineBy, quotationsBy, expiringWithin } = parseDashboardParams(raw);
  const canExport = hasGrant(grants, 'reports.export');
  const [pipeline, quotations, approvals, expiring, ownerNames, currencies] = await Promise.all([
    settle(getReport(session, 'pipeline', { ...filters, groupBy: pipelineBy })),
    settle(getReport(session, 'quotations', { ...filters, groupBy: quotationsBy })),
    settle(getReport(session, 'approval_aging', filters)),
    settle(getReport(session, 'quotations_expiring', { ...filters, groupBy: expiringWithin })),
    ownerFilterNames(session, 'opportunities'),
    loadEnabledCurrencies(session),
  ]);
  const owners = [...ownerNames].map(([value, label]) => ({ value, label }));

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Reports', href: '/reports' }, { label: TITLE }]} />
      <PageHeader title={TITLE} />
      <div className={styles.stack}>
        <ReportFilters
          from={filters.from ?? ''}
          to={filters.to ?? ''}
          owner={filters.owner ?? ''}
          source={filters.source ?? ''}
          currency={filters.currency ?? ''}
          owners={owners}
          currencies={currencies}
          pipelineBy={pipelineBy}
          quotationsBy={quotationsBy}
          expiringWithin={expiringWithin}
        />
        <PipelineSection
          {...pipeline}
          exportHref={canExport ? exportHref('pipeline', filters, pipelineBy) : null}
          by={pipelineBy}
          hrefFor={(by) => hrefWith(HERE, raw, { pipelineBy: by })}
        />
        <QuotationsSection
          {...quotations}
          exportHref={canExport ? exportHref('quotations', filters, quotationsBy) : null}
          by={quotationsBy}
          hrefFor={(by) => hrefWith(HERE, raw, { quotationsBy: by })}
        />
        <ApprovalAgingSection
          {...approvals}
          exportHref={canExport ? exportHref('approval_aging', filters) : null}
        />
        <QuotationsExpiringSection
          {...expiring}
          within={expiringWithin}
          hrefFor={(w) => hrefWith(HERE, raw, { expiringWithin: w })}
          exportHref={canExport ? exportHref('quotations_expiring', filters, expiringWithin) : null}
        />
      </div>
    </Page>
  );
}
