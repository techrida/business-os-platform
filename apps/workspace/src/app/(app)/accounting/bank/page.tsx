import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import type { Metadata } from 'next';

import { HubLayout } from '@/components/ui/hub-layout';
import { Alert } from '@/components/ui/alert';
import { getGrants, hasGrant } from '@/lib/grants';
import { requireStaffSession } from '@/lib/bff';
import { listBankAccounts, listBankEntries } from '@/lib/api-bank';
import type { BankAccountSummaryDto, BankEntryDto } from '@bos/contracts';

import { bankFailure } from './_lib/failure';
import { BankAccountTable } from './_components/bank-account-table';
import { BankEntryDialog } from './_components/bank-entry-dialog';
import { PendingEntries } from './_components/pending-entries';

export const metadata: Metadata = { title: 'Bank and cash · Business OS' };
export const dynamic = 'force-dynamic';

export default async function BankPage() {
  const session = await requireStaffSession('/accounting/bank');
  const grants = await getGrants(session);
  const can = (permission: string) => hasGrant(grants, permission as Permission);
  if (!can('bank.read')) {
    return (
      <HubLayout
        entryId="finance.bank"
        title="Bank and cash"
        activeHref="/accounting/bank"
        can={can}
      >
        <Alert tone="info" role="alert">
          Your roles do not include bank and cash accounts.
        </Alert>
      </HubLayout>
    );
  }

  const [accountResult, waitingResult, recentResult] = await Promise.all([
    listBankAccounts(session)
      .then((accounts) => ({ accounts }))
      .catch((error: unknown) => ({ error })),
    listBankEntries(session, { status: 'recorded', limit: 25 })
      .then((rows) => ({ rows }))
      .catch((error: unknown) => ({ error })),
    listBankEntries(session, { status: 'confirmed', limit: 10 })
      .then((rows) => ({ rows }))
      .catch((error: unknown) => ({ error })),
  ]);
  const accounts: BankAccountSummaryDto[] =
    'accounts' in accountResult ? accountResult.accounts : [];
  const waiting: BankEntryDto[] = 'rows' in waitingResult ? waitingResult.rows.items : [];
  const recent: BankEntryDto[] = 'rows' in recentResult ? recentResult.rows.items : [];

  return (
    <HubLayout
      entryId="finance.bank"
      title="Bank and cash"
      activeHref="/accounting/bank"
      can={can}
      actions={
        can('bank.entry.record') ? (
          <BankEntryDialog accounts={accounts} idempotencyKey={randomUUID()} />
        ) : undefined
      }
    >
      {'error' in accountResult ? (
        <Alert tone="error" role="alert">
          {bankFailure(accountResult.error).message}
        </Alert>
      ) : (
        <BankAccountTable accounts={accounts} />
      )}
      <PendingEntries
        waiting={waiting}
        recent={recent}
        canConfirm={can('bank.entry.confirm')}
        {...('error' in waitingResult
          ? { waitingError: bankFailure(waitingResult.error).message }
          : {})}
        {...('error' in recentResult
          ? { recentError: bankFailure(recentResult.error).message }
          : {})}
      />
    </HubLayout>
  );
}
