import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { NotReviewedBanner } from '@/components/ui/not-reviewed-banner';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { listCashAccounts } from '@/lib/api-bank';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { getTaxReturn, listTaxReturns } from '@/lib/api-tax-returns';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';

import { RETURN_STATUS } from '../_lib/forms';
import { ReturnActions } from './_components/return-actions';
import { VatReturnFiguresTable } from './_components/vat-return-figures';

export const metadata: Metadata = { title: 'VAT return · Business OS' };
export const dynamic = 'force-dynamic';

export default async function VatReturnDetailPage({
  params,
}: {
  params: Promise<{ periodId: string }>;
}) {
  const { periodId } = await params;
  if (!isGuid(periodId)) notFound();
  const session = await requireStaffSession('/tax/vat');
  const can = await getPermissionCheck(session);
  const numberSystemsRead = getNumberSystems();
  const hub = (children: ReactNode, actions?: ReactNode) => (
    <HubLayout
      entryId="core.tax"
      title="VAT return"
      activeHref="/tax/vat"
      can={can}
      actions={actions}
    >
      <HubDescription>
        Output VAT less input VAT for each BS month, from the same documents as the two VAT
        registers, by the month each document counts in. Amounts are in NPR.
      </HubDescription>
      {children}
    </HubLayout>
  );
  if (!can('tax.register.read')) {
    return hub(
      <Alert tone="info" role="alert">
        Your roles do not include the VAT return.
      </Alert>,
    );
  }
  const years = await listFiscalYears(session);
  const period = years.flatMap((y) => y.periods).find((p) => p.id === periodId);
  if (period === undefined) notFound();
  const list = (
    await listTaxReturns(session, { kind: 'vat', fiscalPeriodId: periodId, limit: 100 })
  ).items;
  let latest = list[0];
  if (latest !== undefined) latest = await getTaxReturn(session, latest.id);
  const hasNewerRevision = latest !== undefined && list.some((r) => r.revision > latest.revision);
  const canPrepare = can('tax.return.prepare');
  const canFile = can('tax.return.file');
  let accounts: { id: string; label: string; kind: 'bank' | 'cash' }[] = [];
  if (canFile) {
    const [banks, cash] = await Promise.all([
      listCompanyBankAccounts(session).catch(() => []),
      listCashAccounts(session).catch(() => []),
    ]);
    accounts = [
      ...banks
        .filter((a) => a.status === 'active' && a.currency === 'NPR')
        .map((a) => ({ id: a.id, label: a.name, kind: 'bank' as const })),
      ...cash
        .filter((a) => a.status === 'active' && a.currency === 'NPR')
        .map((a) => ({ id: a.id, label: a.name, kind: 'cash' as const })),
    ];
  }
  const numberSystems = await numberSystemsRead;
  const actions = (
    <ReturnActions
      periodId={periodId}
      latest={latest ?? null}
      canPrepare={canPrepare}
      canFile={canFile}
      hasNewerRevision={hasNewerRevision}
      accounts={accounts}
      idempotencyKey={randomUUID()}
    />
  );
  const revisions = list;
  const facts: Fact[] =
    latest === undefined
      ? []
      : [
          { key: 'status', label: 'Status', value: RETURN_STATUS[latest.status].text },
          { key: 'revision', label: 'Revision', value: latest.revision },
          { key: 'filedOn', label: 'Filed on', value: latest.filedOn ?? '-' },
          {
            key: 'filingReference',
            label: 'Filing reference',
            value: latest.filingReference ?? '-',
          },
        ];
  return hub(
    <>
      <h2>{period.name}</h2>
      {latest ? <NotReviewedBanner reviewed={!latest.isExample} /> : null}
      {latest?.filingEnabled === false ? (
        <Alert tone="info">Filing is switched off until the VAT month rule is confirmed.</Alert>
      ) : null}
      {latest === undefined ? (
        <EmptyState title="No return for this month yet." icon="receipt" headingLevel={2}>
          Start the return to see the figures.
        </EmptyState>
      ) : latest.status === 'draft' ? (
        <Alert tone="info">Not prepared yet. Prepare the return to compute the figures.</Alert>
      ) : (
        <VatReturnFiguresTable
          figures={latest.figures}
          tieOut={latest.tieOut}
          paidNpr={latest.paidNpr}
          numberSystems={numberSystems}
        />
      )}
      {latest !== undefined ? <FactList facts={facts} /> : null}
      <nav aria-label="Links">
        <Link href={`/invoices/vat-register?from=${period.startDate}&to=${period.endDate}`}>
          Sales VAT register
        </Link>
        <Link href={`/payables/vat-register?from=${period.startDate}&to=${period.endDate}`}>
          Purchase VAT register
        </Link>
        {latest !== undefined && (latest.status === 'prepared' || latest.status === 'filed') ? (
          <Link href={`/tax/vat/${periodId}/export?id=${latest.id}`}>Export CSV</Link>
        ) : null}
      </nav>
      {revisions.length > 1 ? (
        <Panel title="Earlier revisions">
          <ul>
            {revisions.slice(1).map((r) => (
              <li key={r.id}>
                Revision {r.revision} · {RETURN_STATUS[r.status].text}
                {r.filedOn ? ` · ${r.filedOn}` : ''}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </>,
    actions,
  );
}
