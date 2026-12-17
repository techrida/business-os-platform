import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import {
  POSTING_EXCEPTION_CODES,
  POSTING_EXCEPTION_STATUSES,
  type PostingExceptionStatus,
} from '@bos/contracts';

import { Alert } from '@/components/ui/alert';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { Field } from '@/components/ui/field';
import { Button, LinkButton } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { listPostingExceptions } from '@/lib/api-gl-books';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ExceptionTable } from './exception-table';
import { booksFailure } from '../books/failure';

export const metadata: Metadata = { title: 'Posting exceptions · Business OS' };
export const dynamic = 'force-dynamic';
const PATH = '/accounting/exceptions';
const STATUS_LABEL: Record<PostingExceptionStatus, string> = {
  open: 'Open',
  resolved: 'Resolved',
  ignored_with_reason: 'Ignored',
};

export default async function PostingExceptionsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; code?: string; page?: string; offset?: string }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canRead = can('gl.account.read');
  const canResolve = can('gl.exception.resolve');
  const params = await searchParams;
  const status = POSTING_EXCEPTION_STATUSES.includes(params.status as PostingExceptionStatus)
    ? (params.status as PostingExceptionStatus)
    : 'open';
  const code = POSTING_EXCEPTION_CODES.includes(
    params.code as (typeof POSTING_EXCEPTION_CODES)[number],
  )
    ? (params.code as (typeof POSTING_EXCEPTION_CODES)[number])
    : undefined;
  const page = Math.max(1, Number.isInteger(Number(params.page)) ? Number(params.page) : 1);
  const offset = Number.isInteger(Number(params.offset))
    ? Math.max(0, Number(params.offset))
    : (page - 1) * 25;
  const hub = (children: ReactNode) => (
    <HubLayout
      entryId="finance.ledger"
      title="Posting exceptions"
      activeHref="/accounting/books"
      can={can}
    >
      <HubDescription>Documents the posting rules could not put in the books.</HubDescription>
      {children}
    </HubLayout>
  );
  if (!canRead)
    return hub(
      <Alert tone="info" role="alert">
        Your roles do not include the books.
      </Alert>,
    );
  let result: Awaited<ReturnType<typeof listPostingExceptions>> | null = null;
  let failureMessage: string | null = null;
  try {
    result = await listPostingExceptions(session, { status, code, limit: 25, offset });
  } catch (err) {
    failureMessage = booksFailure(err).message;
  }
  if (!result)
    return hub(
      <Alert tone="error" role="alert">
        {failureMessage ?? 'Could not load posting exceptions.'}
      </Alert>,
    );
  return hub(
    <>
      <nav aria-label="Posting exception status filters">
        {POSTING_EXCEPTION_STATUSES.map((option) => (
          <LinkButton
            key={option}
            href={`${PATH}?status=${option}`}
            variant="secondary"
            aria-current={option === status ? 'page' : undefined}
          >
            {STATUS_LABEL[option]}
          </LinkButton>
        ))}
      </nav>
      <form
        noValidate
        method="get"
        action={PATH}
        style={{ display: 'flex', gap: 12, alignItems: 'end' }}
      >
        <input type="hidden" name="status" value={status} />
        <Field label="Code">
          {(control) => (
            <Select {...control} name="code" defaultValue={code ?? ''}>
              <option value="">All codes</option>
              {POSTING_EXCEPTION_CODES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button type="submit" variant="secondary">
          Filter
        </Button>
      </form>
      <ExceptionTable
        items={result.items}
        total={result.total}
        page={page}
        status={status}
        canResolve={canResolve}
      />
    </>,
  );
}
