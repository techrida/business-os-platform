import { randomUUID } from 'node:crypto';
import { DEFAULT_ROWS, ROWS_OPTIONS, pageWindow } from '@bos/contracts';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { ResultCount } from '@/components/ui/filter-bar';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { getPayablesAging, listPayablesDue } from '@/lib/api-payables-aging';
import { listProjects } from '@/lib/api-projects';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { readList } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { agingFilters, isReportDate } from '../_lib/payables-aging';
import { ReportFilters } from '../_lib/report-filters';
import { DueTable } from './due-table';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Due for payment · Business OS' };
const LIST = { rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS } } as const;
export default async function DuePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession('/payables/due');
  const can = await getPermissionCheck(session);
  const hub = (children: ReactNode) => (
    <HubLayout entryId="core.payments" title="Due for payment" activeHref="/payables/due" can={can}>
      {children}
    </HubLayout>
  );
  const denied = (
    <Alert tone="info" role="alert" title="Your roles do not include payables">
      Ask an administrator if you need access.
    </Alert>
  );
  const mayRequest = can('payables.payment.request');
  if (!can('ap.read') && !mayRequest) return hub(denied);
  const params = await searchParams,
    list = readList(params, LIST);
  const { currency, vendorId, projectId } = agingFilters(params);
  const filters = {
    ...(currency ? { currency } : {}),
    ...(vendorId ? { vendorId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(isReportDate(params.dueFrom) ? { dueFrom: params.dueFrom } : {}),
    ...(isReportDate(params.dueTo) ? { dueTo: params.dueTo } : {}),
  };
  let window = pageWindow(list.page, list.rows);
  let result: Awaited<ReturnType<typeof listPayablesDue>>;
  let bankAccounts: Awaited<ReturnType<typeof listCompanyBankAccounts>>;
  let projects: Awaited<ReturnType<typeof listProjects>>;
  let vendors: { id: string; name: string }[] | undefined;
  try {
    const [initial, banks, aging, projectList] = await Promise.all([
      listPayablesDue(session, { ...filters, limit: window.limit, offset: window.offset }),
      mayRequest ? listCompanyBankAccounts(session).catch(() => []) : Promise.resolve([]),
      can('ap.read') ? getPayablesAging(session, {}).catch(() => null) : Promise.resolve(null),
      listProjects(session).catch(() => ({ items: [], total: 0 })),
    ]);
    window = pageWindow(list.page, list.rows, initial.total);
    bankAccounts = banks;
    projects = projectList;
    result =
      window.page === list.page
        ? initial
        : await listPayablesDue(session, {
            ...filters,
            limit: window.limit,
            offset: window.offset,
          });
    vendors = aging
      ? [...new Map(aging.rows.map((r) => [r.vendor.id, r.vendor])).values()]
      : undefined;
  } catch (e) {
    const f = failureOf(e);
    return hub(
      f.status === 403 ? (
        denied
      ) : (
        <Alert tone="error" role="alert" title="The due list did not load">
          {f.message}
        </Alert>
      ),
    );
  }
  return hub(
    <>
      <ReportFilters
        dates={[
          { name: 'dueFrom', label: 'Due from (AD)', value: filters.dueFrom ?? '' },
          { name: 'dueTo', label: 'Due to (AD)', value: filters.dueTo ?? '' },
        ]}
        currency={currency ?? ''}
        vendorId={vendorId}
        projectId={projectId}
        vendors={vendors}
        projects={projects.items}
        preserve={{ rows: String(list.rows) }}
      />
      <ResultCount shown={result.items.length} total={result.total} noun="bill" />
      {result.items.length === 0 ? (
        <EmptyState icon="banknote" title="No bills are due.">
          No approved bill with an open balance matches these filters.
        </EmptyState>
      ) : (
        <DueTable
          key={`${window.page}:${JSON.stringify(filters)}`}
          rows={result.items}
          bankAccounts={bankAccounts}
          mayRequest={mayRequest}
          idempotencyKey={randomUUID()}
        />
      )}
      <ListPager
        pathname="/payables/due"
        current={params}
        window={window}
        total={result.total}
        label="Due bill pages"
      />
    </>,
  );
}
