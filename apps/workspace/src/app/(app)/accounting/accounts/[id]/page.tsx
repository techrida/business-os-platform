import { AccountLedgerQuerySchema } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { LedgerTable } from '@/components/ui/ledger-table';
import { PeriodPicker } from '@/components/ui/period-picker';
import { parsePeriodParam, type PeriodPickerValue } from '@/components/ui/period-picker-param';
import { getAccountLedger } from '@/lib/api-gl-journals';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { listGlAccounts } from '@/lib/api-gl';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

export const metadata: Metadata = { title: 'Account ledger · Business OS' };
export const dynamic = 'force-dynamic';

export default async function AccountLedgerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  const { id } = await params;
  const path = `/accounting/accounts/${id}`;
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  if (!can('gl.journal.read'))
    return (
      <HubLayout
        entryId="finance.ledger.accounts"
        title="Account ledger"
        activeHref="/accounting/accounts"
        can={can}
      >
        <Alert tone="info" role="alert">
          Your roles do not include journal access.
        </Alert>
      </HubLayout>
    );
  const [years, accounts] = await Promise.all([listFiscalYears(session), listGlAccounts(session)]);
  const account = accounts.find((item) => item.id === id);
  if (!account) notFound();
  const periods = years.flatMap((year) => year.periods);
  const query = await searchParams;
  const selected =
    parsePeriodParam(query.period) ??
    (query.from && query.to ? parsePeriodParam(`${query.from}..${query.to}`) : null);
  const today = kathmanduDateString(new Date());
  const current =
    periods.find((period) => period.startDate <= today && today <= period.endDate) ??
    [...periods].sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
  const pickerValue: PeriodPickerValue =
    selected ??
    (current
      ? { kind: 'period', periodId: current.id }
      : { kind: 'range', from: '2026-01-01', to: '2026-12-31' });
  const range =
    pickerValue.kind === 'period'
      ? periods.find((period) => period.id === pickerValue.periodId)
      : null;
  const ledgerRange =
    pickerValue.kind === 'period' && range
      ? { from: range.startDate, to: range.endDate }
      : pickerValue.kind === 'range'
        ? { from: pickerValue.from, to: pickerValue.to }
        : { from: `${new Date().getFullYear()}-01-01`, to: `${new Date().getFullYear()}-12-31` };
  const request = AccountLedgerQuerySchema.safeParse(ledgerRange);
  const ledger = request.success
    ? await getAccountLedger(session, id, request.data).catch(() => null)
    : null;
  return (
    <HubLayout
      entryId="finance.ledger.accounts"
      title={`${account.code} · ${account.name}`}
      activeHref="/accounting/accounts"
      can={can}
    >
      <PeriodPicker fiscalYears={years} value={pickerValue} param="period" allowRange />
      {!ledger ? (
        <Alert tone="error" role="alert">
          The account ledger could not be loaded.
        </Alert>
      ) : (
        <>
          <form noValidate method="post" action={`/accounting/accounts/${id}/export`}>
            <input type="hidden" name="from" value={ledgerRange.from} />
            <input type="hidden" name="to" value={ledgerRange.to} />
            <button type="submit">Export CSV</button>
          </form>
          <LedgerTable ledger={ledger} />
        </>
      )}
    </HubLayout>
  );
}
