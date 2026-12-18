import type { Metadata } from 'next';

import { getCashFlow } from '@/lib/api-gl-reports';

import { PeriodStatementPage } from '../_components/period-statement-page';

export const metadata: Metadata = { title: 'Cash flow · Business OS' };
export const dynamic = 'force-dynamic';

export default function CashFlowPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return PeriodStatementPage({
    title: 'Cash flow',
    path: '/accounting/reports/cash-flow',
    searchParams,
    useUiButtons: true,
    fetchStatement: (session, query) => getCashFlow(session, query),
  });
}
