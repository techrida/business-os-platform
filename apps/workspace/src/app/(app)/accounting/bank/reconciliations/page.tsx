import { randomUUID } from 'node:crypto';

import {
  BankReconciliationStatusSchema,
  pageWindow,
  type CompanyBankAccount,
} from '@bos/contracts';
import type { Metadata } from 'next';

import { ApiError } from '@/lib/api';
import { listBankReconciliations } from '@/lib/api-bank-reconciliations';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { RawParams } from '@/lib/list-params';
import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';

import { ListPager } from '../../../invoices/_components/list-pager';
import { ReconciliationList } from './_components/reconciliation-list';
import { StartReconciliationDialog } from './_components/start-reconciliation-dialog';
import { reconciliationFailure } from './_lib/failure';

export const metadata: Metadata = { title: 'Reconciliation · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/accounting/bank/reconciliations';
const PAGE_SIZE = 25;

export default async function ReconciliationsPage({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; status?: string; page?: string }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canRead = can('bank.read');
  const canReconcile = can('bank.reconcile');
  if (!canRead) {
    return (
      <HubLayout entryId="finance.bank" title="Reconciliation" activeHref={PATH} can={can}>
        <Alert tone="info" role="alert" title="Your roles do not include bank reconciliations." />
      </HubLayout>
    );
  }

  const params = await searchParams;
  const parsedPage = Number(params.page ?? 1);
  let window = pageWindow(parsedPage, PAGE_SIZE);
  const accountId = params.account && isGuid(params.account) ? params.account : undefined;
  const parsedStatus = BankReconciliationStatusSchema.safeParse(params.status);
  const status = parsedStatus.success ? parsedStatus.data : undefined;
  let rows = [] as Awaited<ReturnType<typeof listBankReconciliations>>['items'];
  let total = 0;
  let accounts: CompanyBankAccount[] = [];
  let problem: { message: string; status: number; reload?: boolean } | null = null;

  try {
    const result = await listBankReconciliations(session, {
      ...(accountId ? { bankAccountId: accountId } : {}),
      ...(status ? { status } : {}),
      limit: window.limit,
      offset: window.offset,
    });
    rows = result.items;
    total = result.total;
    window = pageWindow(window.page, window.limit, total);
    if (canReconcile) {
      accounts = (await listCompanyBankAccounts(session)).filter(
        (account) => account.status === 'active',
      );
    }
  } catch (err) {
    const failure = reconciliationFailure(err, 'load');
    problem = { ...failure, status: err instanceof ApiError ? err.status : 0 };
  }

  const actions =
    canReconcile && !problem ? (
      <StartReconciliationDialog accounts={accounts} idempotencyKey={randomUUID()} />
    ) : undefined;
  const current: RawParams = {
    ...(params.account ? { account: params.account } : {}),
    ...(params.status ? { status: params.status } : {}),
    ...(params.page ? { page: params.page } : {}),
  };

  return (
    <HubLayout
      entryId="finance.bank"
      title="Reconciliation"
      activeHref={PATH}
      can={can}
      actions={actions}
    >
      {problem ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          actions={problem.reload ? <a href={PATH}>Reload this page</a> : null}
        >
          {problem.message}
        </Alert>
      ) : rows.length === 0 ? (
        <EmptyState title="No reconciliations yet. Start one for a bank account." />
      ) : (
        <>
          <ReconciliationList rows={rows} total={total} />
          {total > 0 ? (
            <ListPager
              pathname={PATH}
              current={current}
              window={window}
              total={total}
              label="Reconciliation pages"
            />
          ) : null}
        </>
      )}
    </HubLayout>
  );
}
