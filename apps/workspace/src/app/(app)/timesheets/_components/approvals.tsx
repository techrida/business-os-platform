'use client';

import { useState } from 'react';
import type { BulkTimesheetDecisionBody, BulkTimesheetDecisionResult } from '@bos/contracts';
import { formatKathmandu } from '@bos/locale';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Textarea } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { decideEntriesAction } from '../actions';
import { UNIT_LABELS, type ApprovalRow } from '../types';
import styles from './timesheets.module.css';

type Decision = BulkTimesheetDecisionBody['decision'];
type Outcome = BulkTimesheetDecisionResult['results'][number];
const LABEL = { approve: 'Approve', return: 'Return', reject: 'Reject' };

function outcomeText(outcome: Outcome) {
  switch (outcome.outcome) {
    case 'done':
      return 'Done';
    case 'stale':
      return 'Changed since you opened it, reload';
    case 'not_permitted':
      return 'Not permitted';
    case 'refused':
      return outcome.message ?? 'Refused';
    case 'not_found':
      return 'Not found';
  }
}

export function Approvals({
  rows,
  total,
  canDecide,
}: {
  rows: ApprovalRow[];
  total: number;
  canDecide: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [decision, setDecision] = useState<Decision | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const eligible = rows.filter(
    (row) =>
      canDecide &&
      row.entry &&
      (!outcomes[row.requestId] || outcomes[row.requestId]?.outcome === 'refused'),
  );
  const chosen = eligible.filter((row) => selected.includes(row.requestId));
  const decided = rows.filter((row) => outcomes[row.requestId]?.outcome === 'done').length;
  const pending = Math.max(0, total - decided);

  async function decide(intent: Decision) {
    if (busy || chosen.length === 0 || (intent !== 'approve' && !comment.trim())) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await decideEntriesAction({
        decision: intent,
        ...(intent !== 'approve' ? { comment: comment.trim() } : {}),
        items: chosen.map((row) => ({
          approvalRequestId: row.requestId,
          expectedVersion: row.version,
        })),
      });
      if (response.error || !response.result) {
        setError(response.error ?? 'Could not complete the decision. Try again.');
        return;
      }
      const next = response.result.results;
      setOutcomes((current) => ({
        ...current,
        ...Object.fromEntries(next.map((item) => [item.approvalRequestId, item])),
      }));
      const done = next.filter((item) => item.outcome === 'done').length;
      const summary = `${done} of ${next.length} decisions completed`;
      if (done === next.length) toast.success(summary);
      else toast.warning(summary);
      setSelected([]);
      setDecision(null);
      setComment('');
    } catch {
      setError('Could not complete the decision. Reload to check the current status.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Waiting for your decision"
      description={`${pending} pending time ${pending === 1 ? 'entry' : 'entries'}`}
    >
      {rows.length === 0 ? (
        <EmptyState title="No timesheets waiting for approval">
          New requests will appear here.
        </EmptyState>
      ) : (
        <>
          <div className={styles.actions}>
            <span>{chosen.length} selected</span>
            {(['approve', 'return', 'reject'] as const).map((intent) => (
              <Tooltip
                key={intent}
                content={
                  chosen.length
                    ? LABEL[intent] + ' selected entries'
                    : 'Select entries to decide first'
                }
              >
                <span>
                  <Button
                    variant={intent === 'approve' ? 'primary' : 'secondary'}
                    disabled={busy || chosen.length === 0}
                    onClick={() => {
                      if (intent === 'approve') void decide(intent);
                      else {
                        setDecision(intent);
                        setComment('');
                        setError(undefined);
                      }
                    }}
                  >
                    {LABEL[intent]}
                  </Button>
                </span>
              </Tooltip>
            ))}
          </div>
          {error && !decision && (
            <Alert tone="error" role="alert">
              {error}
            </Alert>
          )}
          {total > rows.length && (
            <Alert>
              Showing the first {rows.length} requests. Reload after deciding these to see the next
              requests.
            </Alert>
          )}
          <Table
            caption="Timesheets awaiting approval"
            minWidth={0}
            className={[styles.table, styles.approvalTable].filter(Boolean).join(' ')}
          >
            <thead>
              <tr>
                <Th>
                  <Checkbox
                    aria-label="Select all requests"
                    disabled={busy || eligible.length === 0}
                    checked={
                      chosen.length === 0
                        ? false
                        : chosen.length === eligible.length
                          ? true
                          : 'indeterminate'
                    }
                    onCheckedChange={(checked) =>
                      setSelected(checked ? eligible.map((row) => row.requestId) : [])
                    }
                  />
                </Th>
                <Th>Person</Th>
                <Th>Project / work item</Th>
                <Th>Work date</Th>
                <Th>Unit / hours</Th>
                <Th>Billable</Th>
                <Th>Description</Th>
                <Th>Approval step</Th>
                <Th>Submitted</Th>
                <Th>Outcome</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const result = outcomes[row.requestId];
                return (
                  <tr key={row.requestId}>
                    <Td data-label="Select">
                      <Checkbox
                        aria-label={
                          'Select request for ' +
                          row.person +
                          ', ' +
                          (row.entry?.description ?? row.requestId)
                        }
                        disabled={busy || !eligible.includes(row)}
                        checked={chosen.includes(row)}
                        onCheckedChange={(checked) =>
                          setSelected((current) =>
                            checked
                              ? [...current, row.requestId]
                              : current.filter((id) => id !== row.requestId),
                          )
                        }
                      />
                    </Td>
                    <Td data-label="Person">{row.person}</Td>
                    <Td data-label="Project / work item">
                      {row.entry?.projectCode ?? '—'}
                      {row.entry?.workItemId && (
                        <span className={styles.subline}>{row.entry.workItemId}</span>
                      )}
                    </Td>
                    <Td data-label="Work date">{row.entry?.workDate ?? '—'}</Td>
                    <Td data-label="Unit / hours">
                      {row.entry && (
                        <>
                          {UNIT_LABELS[row.entry.unit]}
                          <span className={styles.subline}>
                            {Number(row.entry.hours).toFixed(2)} h
                          </span>
                        </>
                      )}
                    </Td>
                    <Td data-label="Billable">
                      {row.entry ? (row.entry.billable ? 'Yes' : 'No') : '—'}
                    </Td>
                    <Td data-label="Description">{row.entry?.description ?? '—'}</Td>
                    <Td data-label="Approval step">{row.reason}</Td>
                    <Td data-label="Submitted">
                      {formatKathmandu(new Date(row.submittedAt), 'date')}
                    </Td>
                    <Td data-label="Outcome">
                      {row.error ? (
                        <Alert tone="error">{row.error}</Alert>
                      ) : result ? (
                        <Badge tone={result.outcome === 'done' ? 'success' : 'error'}>
                          {outcomeText(result)}
                        </Badge>
                      ) : (
                        '—'
                      )}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </>
      )}
      <Dialog
        open={decision !== null}
        onOpenChange={(open) => {
          if (!open) setDecision(null);
        }}
        title={decision ? LABEL[decision] + ' entries' : 'Decision'}
        description="Tell the requester why their time entry needs a change."
        locked={busy}
        closeOnOutsideClick={false}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setDecision(null)}>
              Cancel
            </Button>
            <Button
              disabled={busy || !comment.trim()}
              onClick={() => {
                if (decision) void decide(decision);
              }}
            >
              {decision ? 'Confirm ' + LABEL[decision].toLowerCase() : 'Confirm'}
            </Button>
          </>
        }
      >
        <Field label="Reason">
          {(control) => (
            <Textarea
              {...control}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              maxLength={2000}
              required
              disabled={busy}
              placeholder="Explain the reason"
            />
          )}
        </Field>
        {error && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
      </Dialog>
    </Panel>
  );
}
