'use client';

import { CHANGE_REQUEST_STATUSES, changeDirection } from '@bos/contracts';
import { formatMoney } from '@bos/locale';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { MultiSelect } from '@/components/ui/multi-select';
import { useNumberSystems } from '@/components/ui/number-system-context';
import { PageHeader } from '@/components/ui/page';
import { Table, Td, Th } from '@/components/ui/table';
import type { VisibleChangeRequest } from '../types';
import { CreateDialog } from './request-dialogs';
import { dateLabel, RequestStatus, statusLabels } from './display';
import styles from './change-requests.module.css';

export function ChangeRequestList({
  projectId,
  requests,
  canCreate,
  canUpload,
  initialStatuses,
}: {
  projectId: string;
  requests: VisibleChangeRequest[];
  canCreate: boolean;
  canUpload: boolean;
  initialStatuses: string[];
}) {
  const [statuses, setStatuses] = useState(initialStatuses);
  const numberSystems = useNumberSystems();
  const visible = requests.filter(
    (request) => !statuses.length || statuses.includes(request.status),
  );
  useEffect(() => {
    function sync() {
      const values = new URLSearchParams(window.location.search)
        .getAll('status')
        .flatMap((v) => v.split(','));
      setStatuses(CHANGE_REQUEST_STATUSES.filter((status) => values.includes(status)));
    }
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  function filter(next: string[]) {
    setStatuses(next);
    const url = new URL(window.location.href);
    url.searchParams.delete('status');
    next.forEach((status) => url.searchParams.append('status', status));
    window.history.replaceState(window.history.state, '', url);
  }
  return (
    <div className={styles.stack}>
      <PageHeader
        headingLevel={2}
        floatingActions
        title="Change requests"
        actions={
          canCreate ? <CreateDialog projectId={projectId} canUpload={canUpload} /> : undefined
        }
      />
      <div className={styles.filter}>
        <MultiSelect
          name="status"
          label="Status"
          value={statuses}
          onChange={filter}
          options={CHANGE_REQUEST_STATUSES.map((value) => ({ value, label: statusLabels[value] }))}
          allLabel="All statuses"
          pluralLabel="statuses"
        />
      </div>
      {visible.length ? (
        <Table caption="Change requests" minWidth={760}>
          <thead>
            <tr>
              <Th>Number</Th>
              <Th>Title</Th>
              <Th>Origin</Th>
              <Th>Status</Th>
              <Th align="end">Priced amount</Th>
              <Th>Created</Th>
            </tr>
          </thead>
          <tbody>
            {visible.map((request) => (
              <tr key={request.id}>
                <Td>
                  <Link
                    href={`/projects/${projectId}/change-requests/${request.id}${statuses.length ? '?' + new URLSearchParams(statuses.map((s) => ['status', s])).toString() : ''}`}
                  >
                    {request.number}
                  </Link>
                </Td>
                <Td className={styles.titleCell}>{request.title}</Td>
                <Td>{request.origin === 'portal' ? 'Customer' : 'Staff'}</Td>
                <Td>
                  <RequestStatus status={request.status} />
                </Td>
                <Td align="end">
                  {request.pricing === 'priced' &&
                  request.amount &&
                  request.currency &&
                  request.nprEquivalent ? (
                    <>
                      {formatMoney(request.amount, request.currency, { numberSystems })}
                      <br />
                      <span className={styles.muted}>
                        {changeDirection(request.nprEquivalent) === 'descope'
                          ? 'Descope'
                          : 'Addition'}
                      </span>
                    </>
                  ) : (
                    '—'
                  )}
                </Td>
                <Td>{dateLabel(request.createdAt)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <EmptyState
          headingLevel={3}
          title={requests.length ? 'No matching change requests' : 'No change requests yet'}
        >
          {requests.length
            ? 'Choose another status to see more requests.'
            : 'Customer and staff requests will appear here.'}
        </EmptyState>
      )}
    </div>
  );
}
