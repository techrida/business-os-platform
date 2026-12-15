import { DEFAULT_ROWS, pageWindow, ROWS_OPTIONS, type Permission } from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { getGrants, hasGrant } from '@/lib/grants';
import { requireStaffSession } from '@/lib/bff';
import { listBankAccounts, listUnassignedDeposits } from '@/lib/api-bank';

import { bankFailure } from '../../accounting/bank/_lib/failure';
import { UnassignedTable } from './_components/unassigned-table';

export const metadata: Metadata = { title: 'Unassigned receipts · Business OS' };
export const dynamic = 'force-dynamic';

export default async function UnassignedPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession('/payments/unassigned');
  const grants = await getGrants(session);
  const can = (permission: string) => hasGrant(grants, permission as Permission);
  if (!can('payment.read'))
    return (
      <HubLayout
        entryId="finance.bank"
        title="Unassigned receipts"
        activeHref="/payments/unassigned"
        can={can}
      >
        <Alert tone="info" role="alert">
          Your roles do not include receipts.
        </Alert>
      </HubLayout>
    );
  const params = await props.searchParams;
  const pageValue = Array.isArray(params.page) ? params.page[0] : params.page;
  const rowsValue = Array.isArray(params.rows) ? params.rows[0] : params.rows;
  const selectedRows = ROWS_OPTIONS.includes(Number(rowsValue) as (typeof ROWS_OPTIONS)[number])
    ? Number(rowsValue)
    : DEFAULT_ROWS;
  const pageValueNumber = Number(pageValue ?? 1);
  let window = pageWindow(
    Number.isInteger(pageValueNumber) && pageValueNumber > 0 ? pageValueNumber : 1,
    selectedRows,
  );
  let items = [] as Awaited<ReturnType<typeof listUnassignedDeposits>>['items'];
  let total = 0;
  let failure: string | null = null;
  try {
    const result = await listUnassignedDeposits(session, {
      limit: window.limit,
      offset: window.offset,
    });
    items = result.items;
    total = result.total;
    window = pageWindow(window.page, window.limit, total);
  } catch (error) {
    failure = bankFailure(error).message;
  }
  let accounts: Awaited<ReturnType<typeof listBankAccounts>> | null = null;
  let accountsFailure: string | null = null;
  if (can('payment.verify') && can('bank.read')) {
    try {
      accounts = await listBankAccounts(session);
    } catch (error) {
      accountsFailure = bankFailure(error).message;
      accounts = null;
    }
  }
  return (
    <HubLayout
      entryId="finance.bank"
      title="Unassigned receipts"
      activeHref="/payments/unassigned"
      can={can}
    >
      {failure ? (
        <Alert tone="error" role="alert">
          {failure}
        </Alert>
      ) : (
        <>
          {accountsFailure ? (
            <Alert tone="error" role="alert">
              {accountsFailure}
            </Alert>
          ) : null}
          <UnassignedTable
            items={items}
            total={total}
            page={window.page}
            accounts={accounts}
            window={window}
            current={params}
          />
        </>
      )}
    </HubLayout>
  );
}
