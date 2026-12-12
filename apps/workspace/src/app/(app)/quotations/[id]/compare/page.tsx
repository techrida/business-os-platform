import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { compareQuotation, getQuotation } from '@/components/p2/quotations/api';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getDateFormat, getNumberSystems } from '@/lib/display-settings';

import { CompareTable } from './_components/compare-table';
import { RevisionPicker, pickRevisions } from './_components/revision-picker';

export const metadata: Metadata = { title: 'Compare revisions' };
export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function CompareRevisionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ from?: string | string[]; to?: string | string[] }>;
}) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const path = `/quotations/${encodeURIComponent(id)}`;
  const session = await requireStaffSession(`${path}/compare`);
  const [numberSystems, , loaded] = await Promise.all([
    getNumberSystems(),
    getDateFormat(),
    getQuotation(session, id).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
  ]);
  if (!loaded.ok) {
    const failure = failureOf(loaded.error);
    if (failure.status === 404) notFound();
    return (
      <Page width="narrow">
        <Breadcrumb
          items={[{ label: 'Quotations', href: '/quotations' }, { label: 'Quotation' }]}
        />
        <Alert
          tone={failure.status === 403 ? 'info' : 'error'}
          role="alert"
          title={
            failure.status === 403
              ? 'Your roles do not include quotations'
              : 'This quotation did not load'
          }
          actions={failure.status !== 403 ? <Link href={`${path}/compare`}>Try again</Link> : null}
        >
          {failure.status === 403
            ? 'Quotations are for the sales team and the people who approve them. Ask an administrator if you need access.'
            : failure.message}
        </Alert>
      </Page>
    );
  }
  const detail = loaded.value;
  const query = (await searchParams) ?? {};
  const pair = pickRevisions(detail, first(query.from), first(query.to));
  const compared =
    pair === null
      ? null
      : await compareQuotation(session, id, pair.from.id, pair.to.id).then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        );
  return (
    <Page>
      <Breadcrumb
        items={[
          { label: 'Quotations', href: '/quotations' },
          { label: detail.quotation.number, href: path },
          { label: 'Compare revisions' },
        ]}
      />
      <PageHeader
        title="Compare revisions"
        description={`${detail.quotation.number} · ${detail.customerName}`}
      />
      {pair === null ? (
        <Alert tone="info">
          This quotation has only one revision, so there is nothing to compare.
        </Alert>
      ) : (
        <>
          <RevisionPicker
            key={`${pair.from.id}:${pair.to.id}`}
            versions={detail.versions}
            from={pair.from.id}
            to={pair.to.id}
          />
          {compared?.ok ? (
            <CompareTable
              result={compared.value}
              fromCurrency={pair.from.currency}
              toCurrency={pair.to.currency}
              numberSystems={numberSystems}
            />
          ) : compared ? (
            <Alert tone="error" role="alert">
              {failureOf(compared.error).message}
            </Alert>
          ) : null}
        </>
      )}
      <Link href={path} prefetch={false}>
        Back to the quotation
      </Link>
    </Page>
  );
}
