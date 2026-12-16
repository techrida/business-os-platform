import type { CompanyBankAccount } from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { StatementAccountPicker } from './_components/account-picker';
import { StatementList } from './_components/statement-list';

export const metadata: Metadata = { title: 'Statement import · Business OS' };
export const dynamic = 'force-dynamic';

type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export default async function BankStatementsPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  const session = await requireStaffSession('/accounting/bank/statements');
  const can = await getPermissionCheck(session);
  if (!can('bank.read') && !can('bank.statement.import')) {
    return (
      <HubLayout
        entryId="finance.bank"
        title="Statement import"
        activeHref="/accounting/bank/statements"
        can={can}
      >
        <Alert tone="info" role="alert" title="Your roles do not include bank statements." />
      </HubLayout>
    );
  }
  const query = await searchParams;
  const parsedPage = Number(one(query.page) ?? 1);
  const page = Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;

  let accounts: CompanyBankAccount[] = [];
  let accountsError: string | undefined;
  try {
    accounts = await listCompanyBankAccounts(session, { includeRetired: true });
  } catch (error) {
    accountsError = failureOf(error).message;
  }
  const active = accounts
    .filter((account) => account.status === 'active')
    .map((account) => ({ id: account.id, name: account.name }));

  return (
    <HubLayout
      entryId="finance.bank"
      title="Statement import"
      activeHref="/accounting/bank/statements"
      can={can}
    >
      {accountsError ? (
        <Alert tone="error" role="alert">
          {accountsError}
        </Alert>
      ) : null}
      {can('bank.statement.import') ? <StatementAccountPicker accounts={active} /> : null}
      <StatementList session={session} accounts={accounts} page={page} />
    </HubLayout>
  );
}
