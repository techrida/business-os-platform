import { CURRENCIES, type Currency, type PayablesAgingQuery } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { HubLayout } from '@/components/ui/hub-layout';
import { Select } from '@/components/ui/select';
import { getPayablesAging } from '@/lib/api-payables-aging';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';

import styles from '../payables.module.css';
import { PayablesAgingTable } from './payables-aging-table';

export const metadata: Metadata = { title: 'Payables aging · Business OS' };
export const dynamic = 'force-dynamic';

const HERE = '/payables/aging';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

type Params = {
  asOf?: string | string[];
  currency?: string | string[];
  vendorId?: string | string[];
  projectId?: string | string[];
};

/** One URL parameter, kept only when it is a single string. */
const single = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

const CURRENCY_OPTIONS = [
  { value: '', label: 'All currencies' },
  ...CURRENCIES.map((currency) => ({ value: currency, label: currency })),
];

export default async function PayablesAgingPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  // Invalid values are dropped, never an error: a half-typed URL still shows the report.
  const asOfRaw = single(params.asOf);
  const currencyRaw = single(params.currency);
  const vendorRaw = single(params.vendorId);
  const projectRaw = single(params.projectId);
  const query: PayablesAgingQuery = {
    ...(asOfRaw !== undefined && DATE.test(asOfRaw) ? { asOf: asOfRaw } : {}),
    ...(currencyRaw !== undefined && (CURRENCIES as readonly string[]).includes(currencyRaw)
      ? { currency: currencyRaw as Currency }
      : {}),
    ...(vendorRaw !== undefined && isGuid(vendorRaw) ? { vendorId: vendorRaw } : {}),
    ...(projectRaw !== undefined && isGuid(projectRaw) ? { projectId: projectRaw } : {}),
  };
  const session = await requireStaffSession(HERE);
  const can = await getPermissionCheck(session);
  const numberSystemsRead = getNumberSystems();

  const hub = (children: ReactNode, actions?: ReactNode) => (
    <HubLayout
      entryId="core.payments"
      title="Payables aging"
      activeHref={HERE}
      can={can}
      actions={actions}
    >
      {children}
    </HubLayout>
  );

  if (!can('ap.read'))
    return hub(
      <Alert tone="info" role="alert" title="Your roles do not include payables aging">
        Payables aging is for the finance team. Ask an administrator if you need access.
      </Alert>,
    );

  let report: Awaited<ReturnType<typeof getPayablesAging>> | null = null;
  let problem: { message: string; status: number } | null = null;
  try {
    report = await getPayablesAging(session, query);
  } catch (err) {
    const failure = failureOf(err);
    if (failure.status === 403)
      return hub(
        <Alert tone="info" role="alert" title="Your roles do not include payables aging">
          Payables aging is for the finance team. Ask an administrator if you need access.
        </Alert>,
      );
    problem = { message: failure.message, status: failure.status };
  }

  const numberSystems = await numberSystemsRead;
  const kept = new URLSearchParams();
  for (const [name, value] of Object.entries({
    asOf: query.asOf,
    currency: query.currency,
    vendorId: query.vendorId,
    projectId: query.projectId,
  }))
    if (value !== undefined) kept.set(name, value);

  if (report === null)
    return hub(
      <Alert
        tone="error"
        role="alert"
        title="The aging report did not load"
        actions={<Link href={HERE}>Reload the aging report</Link>}
      >
        {problem?.message ?? 'The aging report did not load.'}
      </Alert>,
    );

  return hub(
    <>
      <form noValidate method="get" action={HERE} className={styles.filter}>
        <Field label="As of (AD)">
          {(control) => (
            <DatePicker
              name="asOf"
              defaultValue={report?.asOf ?? ''}
              max={kathmanduDateString(new Date())}
              {...control}
            />
          )}
        </Field>
        <Field label="Currency">
          {(control) => (
            <Select
              name="currency"
              options={CURRENCY_OPTIONS}
              defaultValue={query.currency ?? ''}
              {...control}
            />
          )}
        </Field>
        {query.vendorId !== undefined ? (
          <input type="hidden" name="vendorId" value={query.vendorId} />
        ) : null}
        {query.projectId !== undefined ? (
          <input type="hidden" name="projectId" value={query.projectId} />
        ) : null}
        <Button type="submit" variant="secondary">
          Show aging
        </Button>
      </form>
      {report.rows.length === 0 ? (
        <EmptyState icon="banknote" title="Nothing is owed to vendors.">
          Nothing was open on <time dateTime={report.asOf}>{when(report.asOf, 'date')}</time>. A
          bill appears here once it is approved and not fully paid.
        </EmptyState>
      ) : (
        <PayablesAgingTable report={report} numberSystems={numberSystems} />
      )}
    </>,
    <LinkButton variant="secondary" href={`${HERE}/export?${kept.toString()}`}>
      Export CSV
    </LinkButton>,
  );
}
