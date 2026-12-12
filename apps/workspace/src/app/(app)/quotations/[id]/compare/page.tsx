import type { QuotationCompareDto, QuotationDetail, QuotationVersionDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { compareQuotation, getQuotation } from '@/components/p2/quotations/api';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';

import { CompareTable } from './_components/compare-table';
import { RevisionPicker } from './_components/revision-picker';
import styles from './_components/compare.module.css';

export const metadata: Metadata = { title: 'Compare revisions' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The two revisions to compare: the ones `from` and `to` name when both are revisions of this quotation and differ,
 * else `to` = the current revision and `from` = the revision it replaced (`supersedesVersionId`), or the next lower
 * revision number when that is missing. null when the quotation has fewer than two revisions.
 */
export function pickRevisions(
  detail: QuotationDetail,
  from: string | undefined,
  to: string | undefined,
): { from: QuotationVersionDto; to: QuotationVersionDto } | null {
  const { versions, quotation } = detail;
  if (versions.length < 2) return null;

  const byId = (value: string | undefined): QuotationVersionDto | undefined =>
    value === undefined
      ? undefined
      : versions.find((v) => v.id.toLowerCase() === value.toLowerCase());
  const chosenFrom = byId(from);
  const chosenTo = byId(to);
  if (chosenFrom !== undefined && chosenTo !== undefined && chosenFrom.id !== chosenTo.id) {
    return { from: chosenFrom, to: chosenTo };
  }

  const current =
    versions.find((v) => v.id === quotation.currentVersionId) ??
    versions.reduce((latest, v) => (v.revisionNo > latest.revisionNo ? v : latest));
  const replaced =
    current.supersedesVersionId === null
      ? undefined
      : versions.find((v) => v.id === current.supersedesVersionId);
  const previous =
    replaced ??
    versions
      .filter((v) => v.revisionNo < current.revisionNo)
      .sort((a, b) => b.revisionNo - a.revisionNo)[0];
  if (previous === undefined) return null;
  return { from: previous, to: current };
}

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export default async function CompareRevisionsPage(props: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ from?: string | string[]; to?: string | string[] }>;
}) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const path = `/quotations/${encodeURIComponent(id)}`;
  const session = await requireStaffSession(`${path}/compare`);

  const { from, to } = (await props.searchParams) ?? {};
  const [numberSystems, loaded] = await Promise.all([
    getNumberSystems(),
    getQuotation(session, id).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
  ]);

  let detail: QuotationDetail;
  if (loaded.ok) {
    detail = loaded.value;
  } else {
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
          actions={
            failure.status !== 403 ? (
              <Link href={`${path}/compare`} prefetch={false}>
                Try again
              </Link>
            ) : null
          }
        >
          {failure.status === 403
            ? 'Quotations are for the sales team and the people who approve them. Ask an administrator if you need access.'
            : failure.message}
        </Alert>
      </Page>
    );
  }

  const { quotation, customerName } = detail;
  const pair = pickRevisions(detail, first(from), first(to));

  const head = (
    <>
      <Breadcrumb
        items={[
          { label: 'Quotations', href: '/quotations' },
          { label: quotation.number, href: path },
          { label: 'Compare revisions' },
        ]}
      />
      <PageHeader
        title="Compare revisions"
        description={`${quotation.number} · ${customerName}`}
      />
    </>
  );

  if (pair === null) {
    return (
      <Page>
        {head}
        <Alert tone="info" role="status">
          This quotation has only one revision, so there is nothing to compare.{' '}
          <Link href={path} prefetch={false}>
            Back to the quotation
          </Link>
        </Alert>
      </Page>
    );
  }

  let result: QuotationCompareDto | null = null;
  let failureText: string | null = null;
  try {
    result = await compareQuotation(session, id, pair.from.id, pair.to.id);
  } catch (error) {
    failureText = failureOf(error).message;
  }

  return (
    <Page>
      {head}
      <div className={styles.page}>
        <RevisionPicker versions={detail.versions} from={pair.from.id} to={pair.to.id} />
        {failureText !== null ? (
          <Alert tone="error" role="alert" title="The comparison did not load">
            {failureText}
          </Alert>
        ) : result !== null ? (
          <CompareTable
            result={result}
            fromCurrency={pair.from.currency}
            toCurrency={pair.to.currency}
            numberSystems={numberSystems}
          />
        ) : null}
      </div>
    </Page>
  );
}
