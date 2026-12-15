import { randomUUID } from 'node:crypto';

import type { BankImportProfileDto, BankStatementDetailDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { ApiError } from '@/lib/api';
import { getBankImportProfile, getBankStatement } from '@/lib/api-bank-statements';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import styles from '../../bank.module.css';
import { ColumnMapping } from './_components/column-mapping';
import { StatementPreview } from './_components/statement-preview';
import { StatementUpload } from './_components/statement-upload';
import { statementFailure } from './_lib/failure';

export const metadata: Metadata = { title: 'Statement import · Business OS' };
export const dynamic = 'force-dynamic';

type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export default async function StatementImportPage({
  params,
  searchParams,
}: {
  params: Promise<{ accountId: string }>;
  searchParams: Promise<Search>;
}) {
  const { accountId } = await params;
  const query = await searchParams;
  const session = await requireStaffSession(`/accounting/bank/${accountId}/import`);
  if (!isGuid(accountId)) notFound();
  const can = await getPermissionCheck(session);
  if (!can('bank.statement.import')) {
    return (
      <HubLayout
        entryId="finance.bank"
        title="Statement import"
        activeHref="/accounting/bank/statements"
        can={can}
      >
        <Alert tone="info" role="alert">
          Your roles do not include importing statements.
        </Alert>
      </HubLayout>
    );
  }

  const uploadError = one(query.error)?.slice(0, 300);
  let profile: BankImportProfileDto | null = null;
  let accountName = '';
  let stateError: string | undefined;
  try {
    const [accounts, loadedProfile] = await Promise.all([
      listCompanyBankAccounts(session, { includeRetired: true }),
      getBankImportProfile(session, accountId),
    ]);
    accountName = accounts.find((account) => account.id === accountId)?.name ?? '';
    profile = loadedProfile;
  } catch (error) {
    stateError = statementFailure(error).message;
  }

  let statement: BankStatementDetailDto | null = null;
  let statementMissing = false;
  const statementQuery = one(query.statement);
  if (statementQuery !== undefined && isGuid(statementQuery)) {
    try {
      statement = await getBankStatement(session, statementQuery);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) statementMissing = true;
      else stateError = statementFailure(error).message;
    }
  }

  const editing = one(query.edit) === 'columns';
  return (
    <HubLayout
      entryId="finance.bank"
      title="Statement import"
      activeHref="/accounting/bank/statements"
      can={can}
    >
      {accountName !== '' ? <p className={styles.note}>{accountName}</p> : null}
      {uploadError ? (
        <Alert tone="error" role="alert">
          {uploadError}
        </Alert>
      ) : null}
      {stateError ? (
        <Alert tone="error" role="alert">
          {stateError}
        </Alert>
      ) : null}
      {statementMissing ? (
        <Alert tone="error" role="alert">
          We could not find that statement.
        </Alert>
      ) : null}
      {stateError ? null : profile === null || editing ? (
        <ColumnMapping accountId={accountId} profile={profile} idempotencyKey={randomUUID()} />
      ) : statement !== null ? (
        <StatementPreview
          statement={statement}
          idempotencyKey={randomUUID()}
          key={`${statement.id}:${statement.version}`}
        />
      ) : (
        <div className={styles.rows}>
          <StatementUpload accountId={accountId} />
          <p>
            <Link href={`/accounting/bank/${accountId}/import?edit=columns`}>
              Change the columns
            </Link>
          </p>
        </div>
      )}
    </HubLayout>
  );
}
