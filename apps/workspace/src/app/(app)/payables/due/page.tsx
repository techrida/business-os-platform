import { CURRENCIES, DEFAULT_ROWS, ROWS_OPTIONS, type Currency, pageWindow } from '@bos/contracts';
import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { HubLayout } from '@/components/ui/hub-layout';
import { Select } from '@/components/ui/select';
import { getPayablesAging, listPayablesDue } from '@/lib/api-payables-aging';
import { failureOf } from '@/lib/api-kernel';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { listProjects } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { readList, type RawParams } from '@/lib/list-params';

import { ListPager } from '../../invoices/_components/list-pager';
import styles from '../payables.module.css';
import { DueTable } from './due-table';

export const metadata: Metadata = { title: 'Due for payment · Business OS' };
export const dynamic = 'force-dynamic';

const HERE = '/payables/due';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The URL params this page reads: invalid values are dropped, never an error. */
const LIST = {
  single: {
    dueFrom: DATE,
    dueTo: DATE,
    currency: CURRENCIES,
    vendorId: GUID,
    projectId: GUID,
  },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

const CURRENCY_OPTIONS = [
  { value: '', label: 'All currencies' },
  ...CURRENCIES.map((currency) => ({ value: currency, label: currency })),
];

export default async function DueForPaymentPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const list = readList(params, LIST);
  const session = await requireStaffSession(HERE);
  const can = await getPermissionCheck(session);

  const mayRequest = can('payables.payment.request');
  const hub = (children: ReactNode) => (
    <HubLayout entryId="core.payments" title="Due for payment" activeHref={HERE} can={can}>
      {children}
    </HubLayout>
  );

  if (!can('ap.read') && !mayRequest)
    return hub(
      <Alert tone="info" role="alert" title="Your roles do not include payables">
        Ask an administrator if you need access.
      </Alert>,
    );

  const filters = {
    ...(list.single.dueFrom !== undefined ? { dueFrom: list.single.dueFrom } : {}),
    ...(list.single.dueTo !== undefined ? { dueTo: list.single.dueTo } : {}),
    ...(list.single.currency !== undefined ? { currency: list.single.currency as Currency } : {}),
    ...(list.single.vendorId !== undefined ? { vendorId: list.single.vendorId } : {}),
    ...(list.single.projectId !== undefined ? { projectId: list.single.projectId } : {}),
  };

  // The filter options: the vendors with something open (the aging read) and the entity's projects. A failed
  // option read only drops that field, never the list.
  const vendorsRead = can('ap.read')
    ? getPayablesAging(session, {}).then(
        (report) => {
          const seen = new Map<string, string>();
          for (const row of report.rows) seen.set(row.vendor.id, row.vendor.name);
          return [...seen].map(([id, name]) => ({ id, name }));
        },
        () => [],
      )
    : Promise.resolve([]);
  const projectsRead = listProjects(session).then(
    (result) => result.items,
    () => [],
  );
  const banksRead = mayRequest
    ? listCompanyBankAccounts(session).catch(() => [])
    : Promise.resolve([]);

  const fetchPage = (window: ReturnType<typeof pageWindow>) =>
    listPayablesDue(session, { ...filters, limit: window.limit, offset: window.offset });
  let window = pageWindow(list.page, list.rows);
  let rows: Awaited<ReturnType<typeof listPayablesDue>>['items'];
  let total = 0;
  try {
    let result = await fetchPage(window);
    // A page number past the end (a stale link) shows the last page instead of an empty table.
    const clamped = pageWindow(list.page, list.rows, result.total);
    if (result.items.length === 0 && result.total > 0 && clamped.page !== window.page) {
      window = clamped;
      result = await fetchPage(window);
    } else {
      window = clamped;
    }
    rows = result.items;
    total = result.total;
  } catch (err) {
    const failure = failureOf(err);
    if (failure.status === 403)
      return hub(
        <Alert tone="info" role="alert" title="Your roles do not include payables">
          Ask an administrator if you need access.
        </Alert>,
      );
    return hub(
      <Alert tone="error" role="alert" title="The due list did not load">
        {failure.message}
      </Alert>,
    );
  }

  const [vendors, projects, bankAccounts] = await Promise.all([
    vendorsRead,
    projectsRead,
    banksRead,
  ]);

  return hub(
    <>
      <form noValidate method="get" action={HERE} className={styles.filter}>
        <Field label="Due from (AD)">
          {(control) => (
            <DatePicker name="dueFrom" defaultValue={filters.dueFrom ?? ''} {...control} />
          )}
        </Field>
        <Field label="Due to (AD)">
          {(control) => <DatePicker name="dueTo" defaultValue={filters.dueTo ?? ''} {...control} />}
        </Field>
        <Field label="Currency">
          {(control) => (
            <Select
              name="currency"
              options={CURRENCY_OPTIONS}
              defaultValue={filters.currency ?? ''}
              {...control}
            />
          )}
        </Field>
        {vendors.length > 0 ? (
          <Field label="Vendor">
            {(control) => (
              <Select
                name="vendorId"
                options={[
                  { value: '', label: 'All vendors' },
                  ...vendors.map((vendor) => ({ value: vendor.id, label: vendor.name })),
                ]}
                defaultValue={filters.vendorId ?? ''}
                {...control}
              />
            )}
          </Field>
        ) : null}
        {projects.length > 0 ? (
          <Field label="Project">
            {(control) => (
              <Select
                name="projectId"
                options={[
                  { value: '', label: 'All projects' },
                  ...projects.map((project) => ({ value: project.id, label: project.name })),
                ]}
                defaultValue={filters.projectId ?? ''}
                {...control}
              />
            )}
          </Field>
        ) : null}
        <Button type="submit" variant="secondary">
          Show bills
        </Button>
      </form>
      {rows.length === 0 ? (
        <EmptyState icon="banknote" title="No bills are due.">
          No approved bill with an open balance matches these filters.
        </EmptyState>
      ) : (
        <>
          <DueTable
            rows={rows}
            bankAccounts={bankAccounts}
            mayRequest={mayRequest}
            idempotencyKey={randomUUID()}
          />
          <ListPager
            pathname={HERE}
            current={params}
            window={window}
            total={total}
            label="Due bill pages"
          />
        </>
      )}
    </>,
  );
}
