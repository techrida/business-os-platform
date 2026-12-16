import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { getGlBooks, getPostingRun, listPostingRuns, listSignoffs } from '@/lib/api-gl-books';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { BooksState } from './books-state';
import { OpenBooksDialog } from './open-books-dialog';
import { RebuildButton } from './rebuild-button';
import { SignoffList } from './signoffs';
import { StartTrialButton } from './start-trial-button';
import { TieOutTable } from './tie-out-table';
import { booksFailure } from './failure';

export const metadata: Metadata = { title: 'Books · Business OS' };
export const dynamic = 'force-dynamic';
const PATH = '/accounting/books';

export default async function BooksPage() {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canManage = can('gl.books.manage');
  const canResolve = can('gl.exception.resolve');
  const canOpen = can('gl.books.open');
  const canRead = can('gl.account.read');
  const hub = (children: ReactNode, actions?: ReactNode) => (
    <HubLayout entryId="finance.ledger" title="Books" activeHref={PATH} can={can} actions={actions}>
      <HubDescription>
        Start the books in trial, rebuild them from the documents, and open them when the accountant
        has signed off.
      </HubDescription>
      {children}
    </HubLayout>
  );
  if (!canManage && !canResolve && !canOpen)
    return hub(
      <Alert tone="info" role="alert">
        Your roles do not include the books.
      </Alert>,
    );

  let data: {
    books: Awaited<ReturnType<typeof getGlBooks>>;
    signoffs: Awaited<ReturnType<typeof listSignoffs>>;
    run: Awaited<ReturnType<typeof getPostingRun>> | null;
  } | null = null;
  let failure: ReturnType<typeof booksFailure> | null = null;
  try {
    const [books, signoffs, runs] = await Promise.all([
      getGlBooks(session),
      canRead ? listSignoffs(session) : Promise.resolve([]),
      canManage ? listPostingRuns(session, { limit: 1 }) : Promise.resolve({ items: [], total: 0 }),
    ]);
    const run = runs.items[0] ? await getPostingRun(session, runs.items[0].id) : null;
    data = { books, signoffs, run };
  } catch (err) {
    failure = booksFailure(err);
  }

  if (!data) {
    const message = failure ?? { message: 'Could not load the books.', reload: false };
    return hub(
      <Alert
        tone="error"
        role="alert"
        actions={
          message.reload ? (
            <LinkButton href={PATH} variant="secondary">
              Reload
            </LinkButton>
          ) : null
        }
      >
        {message.message}
      </Alert>,
    );
  }

  const { books, signoffs, run } = data;
  const actions = (
    <>
      {canManage && books.state === 'setup' ? (
        <StartTrialButton version={books.version} keySeed={randomUUID()} />
      ) : null}
      {canManage && books.state === 'trial' ? (
        <RebuildButton
          version={books.version}
          running={books.runningRunId !== null}
          keySeed={randomUUID()}
        />
      ) : null}
      {canOpen && books.state === 'trial' ? (
        <OpenBooksDialog version={books.version} keySeed={randomUUID()} />
      ) : null}
    </>
  );
  return hub(
    <>
      <BooksState books={books} canManage={canManage} keySeed={randomUUID()} />
      {can('gl.journal.prepare') ? (
        <p>
          <Link href="/accounting/opening">Opening balances</Link>
        </p>
      ) : null}
      {books.openExceptions > 0 ? (
        <p>
          <Link href="/accounting/exceptions">Posting exceptions ({books.openExceptions})</Link>
        </p>
      ) : null}
      {run ? <TieOutTable run={run} /> : null}
      <SignoffList signoffs={signoffs} canRecord={canManage} keySeed={randomUUID()} />
    </>,
    actions,
  );
}
