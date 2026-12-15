'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { TimesheetStatus, WorkdaySettingsDto } from '@bos/contracts';
import { timesheetEntryEditable } from '@bos/contracts/constants';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Select } from '@/components/ui/field';
import { Pagination } from '@/components/ui/pagination';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { deleteEntryAction, submitEntriesAction } from '../actions';
import {
  STATUS_LABELS,
  UNIT_LABELS,
  type EntryRow,
  type ProjectOption,
  type ReadResult,
} from '../types';
import { Logger } from './logger';
import styles from './timesheets.module.css';

const LOCK_REASON = 'Submitted entries are locked until they are returned';

export function EntriesTable({
  rows,
  canWrite,
  canSubmit,
  canCost,
  busy,
  selected,
  onSelect,
  onEdit,
  onDelete,
}: {
  rows: EntryRow[];
  canWrite: boolean;
  canSubmit: boolean;
  canCost: boolean;
  busy: boolean;
  selected: string[];
  onSelect: (id: string, checked: boolean) => void;
  onEdit: (row: EntryRow) => void;
  onDelete: (row: EntryRow) => void;
}) {
  return (
    <Table caption="My time entries" minWidth={0} className={styles.table ?? ''}>
      <thead>
        <tr>
          <Th>
            <span className="sr-only">Select</span>
          </Th>
          <Th>Date</Th>
          <Th>Project</Th>
          <Th>Work item</Th>
          <Th>Unit / hours</Th>
          <Th>Billable</Th>
          <Th>Description</Th>
          <Th>Status</Th>
          {canCost && (
            <>
              <Th>Cost</Th>
              <Th>Billable amount</Th>
            </>
          )}
          <Th>Actions</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const editable = timesheetEntryEditable(row.status);
          const reason = !editable ? LOCK_REASON : busy ? 'An action is in progress' : undefined;
          const editReason =
            reason ?? (!canWrite ? 'You do not have access to edit entries' : undefined);
          const selectReason =
            reason ?? (!canSubmit ? 'You do not have access to submit entries' : undefined);
          const flagged = row.status === 'returned' || row.status === 'rejected';
          return (
            <tr key={row.id} className={flagged ? styles.flagged : undefined}>
              <Td data-label="Select">
                <Checkbox
                  aria-label={'Select entry ' + row.description}
                  checked={selected.includes(row.id) && editable}
                  disabled={!!selectReason}
                  disabledReason={selectReason}
                  onCheckedChange={(checked) => onSelect(row.id, checked)}
                />
              </Td>
              <Td data-label="Date">{row.workDate}</Td>
              <Td data-label="Project">{row.projectCode}</Td>
              <Td data-label="Work item">{row.workItemName ?? '—'}</Td>
              <Td data-label="Unit / hours">
                {UNIT_LABELS[row.unit]}
                <span className={styles.subline}>{Number(row.hours).toFixed(2)} h</span>
              </Td>
              <Td data-label="Billable">{row.billable ? 'Yes' : 'No'}</Td>
              <Td data-label="Description">{row.description}</Td>
              <Td data-label="Status">
                <Badge
                  tone={
                    row.status === 'approved'
                      ? 'success'
                      : flagged
                        ? 'error'
                        : row.status === 'draft'
                          ? 'neutral'
                          : 'pending'
                  }
                >
                  {STATUS_LABELS[row.status]}
                </Badge>
                {row.reason && flagged && <div className={styles.reason}>{row.reason}</div>}
              </Td>
              {canCost && (
                <>
                  <Td data-label="Cost">
                    {row.computedCost == null ? '—' : row.costCurrency + ' ' + row.computedCost}
                    {row.frozenCostRate != null && (
                      <span className={styles.subline}>{row.frozenCostRate}/h</span>
                    )}
                  </Td>
                  <Td data-label="Billable amount">
                    {row.computedBillableAmount == null
                      ? '—'
                      : row.costCurrency + ' ' + row.computedBillableAmount}
                    {row.frozenBillableRate != null && (
                      <span className={styles.subline}>{row.frozenBillableRate}/h</span>
                    )}
                  </Td>
                </>
              )}
              <Td data-label="Actions">
                <div className={styles.rowActions}>
                  <Tooltip content={editReason ?? 'Edit this entry'}>
                    <span tabIndex={editReason ? 0 : undefined}>
                      <Button
                        variant="ghost"
                        size="small"
                        disabled={!!editReason}
                        onClick={() => onEdit(row)}
                      >
                        Edit
                      </Button>
                    </span>
                  </Tooltip>
                  <Tooltip content={editReason ?? 'Delete this entry'}>
                    <span tabIndex={editReason ? 0 : undefined}>
                      <Button
                        variant="ghost"
                        size="small"
                        disabled={!!editReason}
                        onClick={() => onDelete(row)}
                      >
                        Delete
                      </Button>
                    </span>
                  </Tooltip>
                  <span className={styles.lock}>
                    {!editable && (
                      <Tooltip content={LOCK_REASON}>
                        <span tabIndex={0} aria-label={LOCK_REASON}>
                          <svg
                            aria-hidden="true"
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                          >
                            <rect x="5" y="10" width="14" height="11" rx="2" />
                            <path d="M8 10V7a4 4 0 0 1 8 0v3" />
                          </svg>
                        </span>
                      </Tooltip>
                    )}
                  </span>
                </div>
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

export function MyTime({
  today,
  settings,
  entries,
  projects,
  projectError,
  canWrite,
  canSubmit,
  canCost,
  from,
  to,
  status,
  offset,
  draftOwner,
}: {
  today: string;
  settings: ReadResult<WorkdaySettingsDto>;
  entries: ReadResult<{ rows: EntryRow[]; total: number }>;
  projects: ProjectOption[];
  projectError?: string | undefined;
  canWrite: boolean;
  canSubmit: boolean;
  canCost: boolean;
  from: string;
  to: string;
  status: TimesheetStatus | '';
  offset: number;
  draftOwner?: string | undefined;
}) {
  const router = useRouter();
  const [edit, setEdit] = useState<EntryRow | null>(null);
  const [formVersion, setFormVersion] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<EntryRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const requestKey = useRef<{ body: string; key: string } | null>(null);
  const loggerRef = useRef<HTMLDivElement>(null);
  const rows = entries.ok ? entries.data.rows : [];
  const candidates = rows.filter(
    (row) => selected.includes(row.id) && timesheetEntryEditable(row.status),
  );
  function url(changes: Record<string, string>) {
    const params = new URLSearchParams({ tab: 'mine', from, to, status, ...changes });
    if (!params.get('status')) params.delete('status');
    return '/timesheets?' + params.toString();
  }
  function filter(changes: Record<string, string>) {
    setSelected([]);
    router.replace(url(changes), { scroll: false });
  }
  function keyFor(body: unknown) {
    const fingerprint = JSON.stringify(body);
    if (requestKey.current?.body !== fingerprint)
      requestKey.current = { body: fingerprint, key: crypto.randomUUID() };
    return requestKey.current.key;
  }
  function resetLogger() {
    setEdit(null);
    setFormVersion((v) => v + 1);
  }
  function refresh() {
    setSelected([]);
    setDeleting(null);
    requestKey.current = null;
    router.refresh();
  }
  async function mutate(kind: 'delete' | 'submit') {
    if (busy) return;
    setError(undefined);
    setBusy(true);
    try {
      const items = candidates.map((row) => ({ id: row.id, expectedVersion: row.version }));
      const result =
        kind === 'delete' && deleting
          ? await deleteEntryAction(
              deleting.id,
              deleting.version,
              keyFor(['delete', deleting.id, deleting.version]),
            )
          : await submitEntriesAction(items, keyFor(['submit', items]));
      if (result.error) {
        setError(result.error);
        return;
      }
      toast.success(kind === 'delete' ? 'Entry deleted' : 'Entries submitted for approval');
      if (
        edit &&
        (kind === 'delete' ? deleting?.id === edit.id : items.some((item) => item.id === edit.id))
      ) {
        resetLogger();
      }
      refresh();
    } catch {
      setError('Could not complete the action. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {!settings.ok && (
        <Alert tone="error" role="alert">
          {settings.message}
        </Alert>
      )}
      {projectError && (
        <Alert tone="error" role="alert">
          {projectError}
        </Alert>
      )}
      {canWrite && settings.ok && !projectError && (
        <div ref={loggerRef}>
          <Logger
            key={edit?.id + ':' + formVersion}
            today={today}
            workdayHours={settings.data.workdayHours}
            projects={projects}
            edit={edit}
            onSaved={() => {
              resetLogger();
              refresh();
            }}
            onCancel={() => setEdit(null)}
            draftOwner={draftOwner}
          />
        </div>
      )}
      <Panel title="My entries">
        <div className={styles.filters}>
          <Field label="From">
            {(control) => (
              <DatePicker
                {...control}
                value={from}
                onChange={(value) => {
                  if (value) filter({ from: value });
                }}
              />
            )}
          </Field>
          <Field label="To">
            {(control) => (
              <DatePicker
                {...control}
                value={to}
                onChange={(value) => {
                  if (value) filter({ to: value });
                }}
              />
            )}
          </Field>
          <Field label="Status">
            {(control) => (
              <Select
                {...control}
                value={status}
                options={[
                  { value: '', label: 'All statuses' },
                  ...Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label })),
                ]}
                onChange={(event) => filter({ status: event.target.value })}
              />
            )}
          </Field>
        </div>
        {canSubmit && (
          <div className={styles.actions}>
            <span>{candidates.length} selected</span>
            <Tooltip
              content={
                candidates.length
                  ? 'Submit selected entries for approval'
                  : 'Select draft or returned entries first'
              }
            >
              <span>
                <Button
                  disabled={busy || candidates.length === 0}
                  onClick={() => void mutate('submit')}
                >
                  Submit for approval
                </Button>
              </span>
            </Tooltip>
          </div>
        )}
        {error && !deleting && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
        {!entries.ok ? (
          <Alert tone="error" role="alert">
            {entries.message}
          </Alert>
        ) : rows.length === 0 ? (
          <EmptyState title="No entries in this date range">
            Log time or choose another date range.
          </EmptyState>
        ) : (
          <>
            <EntriesTable
              rows={rows}
              canWrite={canWrite && settings.ok && !projectError}
              canSubmit={canSubmit}
              canCost={canCost}
              busy={busy}
              selected={selected}
              onSelect={(id, checked) =>
                setSelected((current) =>
                  checked ? [...current, id] : current.filter((value) => value !== id),
                )
              }
              onEdit={(row) => {
                setEdit(row);
                setFormVersion((v) => v + 1);
                loggerRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
              }}
              onDelete={(row) => {
                setDeleting(row);
                setError(undefined);
              }}
            />
            <Pagination
              summary={`${offset + 1}–${offset + rows.length} of ${entries.data.total} entries`}
              {...(offset > 0
                ? { previousHref: url({ offset: String(Math.max(0, offset - 50)) }) }
                : {})}
              {...(offset + rows.length < entries.data.total
                ? { nextHref: url({ offset: String(offset + 50) }) }
                : {})}
            />
          </>
        )}
      </Panel>
      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="Delete entry?"
        description="This time entry will be permanently deleted."
        tone="destructive"
        locked={busy}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void mutate('delete')}>
              Delete entry
            </Button>
          </>
        }
      >
        {deleting && (
          <p>
            {deleting.description} · {deleting.workDate}
          </p>
        )}
        {error && deleting && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
      </Dialog>
    </>
  );
}
