import type { BankBookDto, Permission } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { getBankBook, listCheques } from '@/lib/api-bank';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { kathmanduDateString } from '@bos/locale';

import { HubLayout } from '@/components/ui/hub-layout';
import { Alert } from '@/components/ui/alert';
import { TabNav } from '@/components/ui/tab-nav';
import { money } from '@/lib/kernel-format';

import { bankFailure } from '../_lib/failure';
import { BankBook } from './_components/bank-book';
import { ChequeRegister } from './_components/cheque-register';

export const metadata: Metadata = { title: 'Bank account · Business OS' };
export const dynamic = 'force-dynamic';

type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export default async function BankAccountPage(props: {
  params: Promise<{ accountId: string }>;
  searchParams: Promise<Search>;
}) {
  const { accountId } = await props.params;
  const params = await props.searchParams;
  const session = await requireStaffSession(`/accounting/bank/${accountId}`);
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

  const kind = one(params.kind) === 'cash' ? 'cash' : 'bank';
  const view = one(params.view) === 'cheques' ? 'cheques' : 'book';
  const today = kathmanduDateString(new Date());
  const from = /^\d{4}-\d{2}-\d{2}$/.test(one(params.from) ?? '')
    ? one(params.from)!
    : `${today.slice(0, 7)}-01`;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(one(params.to) ?? '') ? one(params.to)! : today;
  const parsedPage = Number(one(params.page) ?? 1);
  const page = Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;

  let book: BankBookDto;
  try {
    book = await getBankBook(session, accountId, {
      kind,
      from,
      to,
      limit: 25,
      offset: (page - 1) * 25,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <HubLayout
        entryId="finance.bank"
        title="Bank account"
        activeHref="/accounting/bank"
        can={can}
      >
        <Alert tone="error" role="alert">
          {bankFailure(error).message}
        </Alert>
      </HubLayout>
    );
  }

  const query = (nextView: 'book' | 'cheques') =>
    new URLSearchParams({
      kind,
      ...(nextView === 'cheques' ? { view: 'cheques' } : {}),
    }).toString();
  let chequeList: { items: import('@bos/contracts').ChequeDto[]; total: number } | null = null;
  let chequeError: string | null = null;
  if (view === 'cheques') {
    try {
      chequeList = await listCheques(session, {
        bankAccountId: accountId,
        limit: 25,
        offset: (page - 1) * 25,
      });
    } catch (error) {
      chequeError = bankFailure(error).message;
    }
  }
  return (
    <HubLayout
      entryId="finance.bank"
      title={book.account.name}
      activeHref="/accounting/bank"
      can={can}
    >
      <p>
        {book.account.currency} · Book balance{' '}
        {money(book.account.bookBalance, book.account.currency)}
      </p>
      <TabNav
        label="Account views"
        activeHref={`/accounting/bank/${accountId}?${query(view)}`}
        sticky={false}
        items={[
          { href: `/accounting/bank/${accountId}?${query('book')}`, label: 'Book' },
          ...(kind === 'bank'
            ? [
                {
                  href: `/accounting/bank/${accountId}?${query('cheques')}`,
                  label: 'Cheque register',
                },
              ]
            : []),
        ]}
      />
      {view === 'book' ? (
        <BankBook book={book} from={from} to={to} page={page} accountId={accountId} kind={kind} />
      ) : chequeError ? (
        <Alert tone="error" role="alert">
          {chequeError}
        </Alert>
      ) : chequeList ? (
        <ChequeRegister
          items={chequeList.items}
          total={chequeList.total}
          page={page}
          account={book.account}
          canRecord={can('bank.entry.record')}
          canConfirm={can('bank.entry.confirm')}
        />
      ) : null}
    </HubLayout>
  );
}
