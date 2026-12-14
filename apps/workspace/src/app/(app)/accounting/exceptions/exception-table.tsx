import { randomUUID } from 'node:crypto';
import type { PostingExceptionDto, PostingExceptionStatus } from '@bos/contracts';

import { Table, Td, Th } from '@/components/ui/table';
import { IgnoreDialog } from './ignore-dialog';
import { RetryButton } from './retry-button';

export function ExceptionTable({
  items,
  total,
  page,
  status,
  canResolve,
}: {
  items: PostingExceptionDto[];
  total: number;
  page: number;
  status: PostingExceptionStatus;
  canResolve: boolean;
}) {
  const offset = (page - 1) * 25;
  return (
    <>
      <Table caption="Posting exceptions" minWidth={720}>
        <thead>
          <tr>
            <Th>Date</Th>
            <Th>Document</Th>
            <Th>Event</Th>
            <Th>Reason</Th>
            <Th>Tries</Th>
            {canResolve && status === 'open' ? <Th>Actions</Th> : null}
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr>
              <Td colSpan={canResolve && status === 'open' ? 6 : 5}>
                Every document is in the books.
              </Td>
            </tr>
          ) : (
            items.map((exception) => (
              <tr key={exception.id}>
                <Td>{exception.accountingDate}</Td>
                <Td>{exception.sourceNumber ?? exception.sourceType}</Td>
                <Td>{exception.eventType}</Td>
                <Td>{exception.reasonText}</Td>
                <Td>{exception.attempts}</Td>
                {canResolve && status === 'open' ? (
                  <Td>
                    <RetryButton exception={exception} keySeed={randomUUID()} />{' '}
                    <IgnoreDialog exception={exception} keySeed={randomUUID()} />
                  </Td>
                ) : null}
              </tr>
            ))
          )}
        </tbody>
      </Table>
      <nav aria-label="Posting exception pages">
        {page > 1 ? (
          <a href={`?status=${status}&page=${page - 1}&offset=${offset - 25}`}>Previous</a>
        ) : null}
        <span>
          {' '}
          Page {page} of {Math.max(1, Math.ceil(total / 25))}{' '}
        </span>
        {offset + items.length < total ? (
          <a href={`?status=${status}&page=${page + 1}&offset=${offset + 25}`}>Next</a>
        ) : null}
      </nav>
    </>
  );
}
