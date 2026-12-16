import { randomUUID } from 'node:crypto';

import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { NotReviewedBanner } from '@/components/ui/not-reviewed-banner';
import { getSetting } from '@/lib/api-admin';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { listTaxReturns } from '@/lib/api-tax-returns';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';

import { VatFilingCard } from './_components/vat-filing-card';
import { VatReturnList } from './_components/vat-return-list';

export const metadata: Metadata = { title: 'VAT return · Business OS' };
export const dynamic = 'force-dynamic';

export default async function VatReturnPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string | string[] }>;
}) {
  const session = await requireStaffSession('/tax/vat');
  const can = await getPermissionCheck(session);
  const numberSystemsRead = getNumberSystems();
  const hub = (children: ReactNode) => (
    <HubLayout entryId="core.tax" title="VAT return" activeHref="/tax/vat" can={can}>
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
  let years;
  try {
    years = await listFiscalYears(session);
  } catch {
    return hub(
      <Alert tone="error" role="alert">
        We could not load the fiscal years. Reload the page.
      </Alert>,
    );
  }
  if (years.length === 0) {
    return hub(
      <EmptyState title="No fiscal year yet." icon="calendar-days" headingLevel={2}>
        Create the fiscal year in Accounting first.
      </EmptyState>,
    );
  }
  const params = await searchParams;
  const today = kathmanduDateString(new Date());
  const requested = typeof params.year === 'string' ? params.year : undefined;
  const year =
    years.find((y) => y.id === requested) ??
    years.find((y) => y.startDate <= today && today <= y.endDate) ??
    years[years.length - 1]!;
  let returns: Awaited<ReturnType<typeof listTaxReturns>>['items'] = [];
  let returnsError: string | undefined;
  try {
    returns = (await listTaxReturns(session, { kind: 'vat', fiscalYearId: year.id, limit: 100 }))
      .items;
  } catch {
    returnsError = 'We could not load the VAT returns. Reload the page.';
  }
  const settingAccess = can('settings.finance.write') || can('admin.settings.write');
  const setting = settingAccess
    ? await getSetting(session, 'tax.vat_filing_enabled').catch(() => null)
    : null;
  const numberSystems = await numberSystemsRead;
  return hub(
    <>
      <NotReviewedBanner reviewed={!(returns[0]?.isExample ?? false)} />
      {returns[0]?.filingEnabled === false || setting?.value === false ? (
        <Alert tone="info">Filing is switched off until the VAT month rule is confirmed.</Alert>
      ) : null}
      {setting !== null ? (
        <VatFilingCard
          enabled={setting.value === true}
          version={setting.version}
          idempotencyKey={randomUUID()}
        />
      ) : null}
      <nav aria-label="Fiscal year">
        {years.map((y) => (
          <Link
            key={y.id}
            href={`/tax/vat?year=${y.id}`}
            aria-current={y.id === year.id ? 'page' : undefined}
          >
            {y.label}
          </Link>
        ))}
      </nav>
      {returnsError ? (
        <Alert tone="error" role="alert">
          {returnsError}
        </Alert>
      ) : null}
      <VatReturnList periods={year.periods} returns={returns} numberSystems={numberSystems} />
    </>,
  );
}
