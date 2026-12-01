'use client';

import {
  CLOSURE_CHECKLIST_ITEMS,
  closureComplete,
  ProjectDtoSchema,
  type ClosureChecklistItem,
  type ProjectDto,
} from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { HeaderAction } from '@/components/ui/header-action';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';

import styles from './closure.module.css';

const labels: Record<ClosureChecklistItem, string> = {
  deliverables_accepted: 'Deliverables accepted',
  uat_signed_off: 'UAT signed off',
  billing_complete: 'Billing reconciled',
  support_handover: 'Support handover completed',
  profitability_reviewed: 'Profitability reviewed',
};

export function ProjectClosure({
  project,
  isAssignedPm,
  canClose,
}: {
  project: ProjectDto;
  isAssignedPm: boolean;
  canClose: boolean;
}) {
  const router = useRouter();
  const [item, setItem] = useState<ClosureChecklistItem | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [completeOpen, setCompleteOpen] = useState(false);
  const [current, setCurrent] = useState(project);
  const terminal = current.status === 'completed' || current.status === 'cancelled';
  const canVerify = isAssignedPm && canClose && !terminal;
  const passed = current.closure.filter((entry) => entry.state !== 'open').length;
  const missing = !canClose
    ? ['You do not have permission to complete this project.']
    : [
        ...(!closureComplete(current.closure)
          ? ['Complete all 5 closure checklist items before marking the project Completed.']
          : []),
        ...(current.status !== 'uat' ? ['Project must be in UAT before it can be completed.'] : []),
      ];

  async function command(path: string, body: object, success: string) {
    setBusy(true);
    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(current.id)}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedVersion: current.version, ...body }),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const error = z.object({ error: z.object({ message: z.string() }) }).safeParse(result);
        throw new Error(error.data?.error.message ?? 'The project could not be updated.');
      }
      setCurrent(ProjectDtoSchema.parse(result));
      toast.success(success);
      router.refresh();
      return true;
    } catch (error) {
      toast.error('Could not update project', {
        description: error instanceof Error ? error.message : 'Please try again.',
      });
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Closure checklist"
      description={`${passed} of 5 items verified`}
      actions={
        <HeaderAction
          missing={missing}
          missingTitle="Cannot complete project"
          disabled={busy}
          onClick={() => setCompleteOpen(true)}
        >
          Complete Project
        </HeaderAction>
      }
    >
      <div className={styles.content}>
        {!isAssignedPm ? (
          <Alert>Only the assigned Project Manager can verify closure items.</Alert>
        ) : !canClose ? (
          <Alert>You do not have permission to verify closure items.</Alert>
        ) : terminal ? (
          <Alert>This project is closed. The checklist is read-only.</Alert>
        ) : null}
        <Table caption="Mandatory closure checklist" minWidth={640}>
          <thead>
            <tr>
              <Th>Checklist item</Th>
              <Th>Status</Th>
              <Th>Verification</Th>
              <Th align="end">Action</Th>
            </tr>
          </thead>
          <tbody>
            {CLOSURE_CHECKLIST_ITEMS.map((key) => {
              const entry = current.closure.find((row) => row.item === key);
              const state = entry?.state ?? 'open';
              return (
                <tr key={key}>
                  <Th scope="row">{labels[key]}</Th>
                  <Td>
                    <Badge
                      tone={
                        state === 'done' ? 'success' : state === 'waived' ? 'warning' : 'neutral'
                      }
                    >
                      {state === 'done' ? 'Done' : state === 'waived' ? 'Waived' : 'Open'}
                    </Badge>
                  </Td>
                  <Td>
                    <div className={styles.verification}>
                      {entry?.note && <span>{entry.note}</span>}
                      {entry?.completedAt && (
                        <time dateTime={entry.completedAt}>
                          {new Date(entry.completedAt).toLocaleString()}
                        </time>
                      )}
                      {state === 'waived' && (
                        <span>Waiver approval: {entry?.waiverApprovalRequestId}</span>
                      )}
                      {!entry?.note && !entry?.completedAt && state !== 'waived' && '—'}
                    </div>
                  </Td>
                  <Td align="end">
                    {canVerify && state === 'open' && (
                      <Button
                        size="small"
                        variant="secondary"
                        disabled={busy}
                        aria-label={`Mark done: ${labels[key]}`}
                        onClick={() => {
                          setNote('');
                          setItem(key);
                        }}
                      >
                        Mark done
                      </Button>
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </div>
      <Dialog
        open={item !== null}
        onOpenChange={(open) => {
          if (!open) setItem(null);
        }}
        locked={busy}
        title={item ? `Verify ${labels[item].toLowerCase()}` : 'Verify closure item'}
        description="Confirm this requirement has been met."
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setItem(null)}>
              Cancel
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                if (item)
                  void command(
                    'closure-items',
                    { item, ...(note.trim() ? { note: note.trim() } : {}) },
                    'Closure item verified',
                  ).then((saved) => {
                    if (saved) setItem(null);
                  });
              }}
            >
              Mark done
            </Button>
          </>
        }
      >
        <Field label="Verification note" optional>
          {(control) => (
            <Textarea
              {...control}
              maxLength={2000}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          )}
        </Field>
      </Dialog>
      <ConfirmDialog
        open={completeOpen}
        onOpenChange={setCompleteOpen}
        title="Complete project?"
        description="All closure requirements are verified. Completing the project closes it to further changes."
        confirmLabel="Complete Project"
        onConfirm={() => command('complete', {}, 'Project completed')}
      />
    </Panel>
  );
}
