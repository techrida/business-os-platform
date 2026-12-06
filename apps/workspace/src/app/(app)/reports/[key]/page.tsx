import type { ReportResult } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { failureOf } from '@/lib/api-kernel';
import { getReport } from '@/lib/api-reports';
import { requireStaffSession } from '@/lib/bff';

import { ReportView } from '../_components/report-view';

export const metadata: Metadata = { title: 'Report · Business OS' };
export const dynamic = 'force-dynamic';

const REPORT_KEY = /^[a-z][a-z0-9_]{1,39}$/;
const FILTER_KEYS = ['from', 'to', 'currency', 'groupBy'] as const;

function Notice({
  tone,
  title,
  reload,
}: {
  tone: 'info' | 'error';
  title: string;
  reload?: string;
}) {
  return (
    <Page>
      <Breadcrumb items={[{ label: 'Reports', href: '/reports' }, { label: 'Report' }]} />
      <PageHeader title="Report" />
      <Alert
        tone={tone}
        role="alert"
        title={title}
        actions={reload === undefined ? null : <Link href={reload}>Reload the report</Link>}
      />
    </Page>
  );
}

export default async function ReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { key } = await params;
  if (!REPORT_KEY.test(key)) notFound();
  const here = `/reports/${key}`;
  const session = await requireStaffSession(here);

  const raw = await searchParams;
  const filters: Record<string, string> = {};
  for (const name of FILTER_KEYS) {
    const value = raw[name];
    if (typeof value === 'string') filters[name] = value;
  }

  let result: ReportResult;
  try {
    result = await getReport(session, key, filters);
  } catch (err) {
    const { status } = failureOf(err);
    if (status === 404) notFound();
    if (status === 403)
      return <Notice tone="info" title="You do not have access to this report." />;
    return <Notice tone="error" title="The report could not be loaded." reload={here} />;
  }

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Reports', href: '/reports' }, { label: result.title }]} />
      <PageHeader title={result.title} description={result.definition} />
      <ReportView result={result} xLabel={result.columns[0]?.label ?? ''} />
    </Page>
  );
}
