'use client';

import type { TravelAdvanceDto } from '@bos/contracts';
import { Dec } from '@bos/locale';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent, type ReactNode } from 'react';

import { nprText } from '@/components/people/labels/expenses';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { MoneyInput } from '@/components/ui/number-input';
import { Panel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';

import {
  cancelAdvanceAction,
  requestRefundAction,
  sendToRecoveryAction,
  settleWithClaimAction,
  writeOffAction,
} from '@/app/(app)/expenses/advances/actions';
import { linkAdvanceAction as linkClaimAdvanceAction } from '@/app/(app)/expenses/actions';
import styles from './expenses.module.css';

export interface AdvanceActionsProps {
  advance: TravelAdvanceDto;
  canClaim: boolean;
  canRecover: boolean;
}

const OPEN_COLLECT_KINDS = ['advance_refund_due', 'advance_payroll_recovery'] as const;

function ReasonDialog({
  open,
  onOpenChange,
  onOpen,
  formId,
  triggerLabel,
  title,
  submitLabel,
  tone,
  pending,
  message,
  reason,
  onReasonChange,
  onSubmit,
  extraFields,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpen: () => void;
  formId: string;
  triggerLabel: string;
  title: string;
  submitLabel: string;
  tone?: 'destructive';
  pending: boolean;
  message: string | null;
  reason: string;
  onReasonChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  extraFields?: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        <Button variant="secondary" onClick={onOpen}>
          {triggerLabel}
        </Button>
      }
      title={title}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={pending}>
            {submitLabel}
          </Button>
        </>
      }
      tone={tone}
      locked={pending}
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => void onSubmit(event)}
        className={styles.line}
      >
        {message ? (
          <Alert tone="error" role="alert">
            {message}
          </Alert>
        ) : null}
        {extraFields}
        <Field label="Reason">
          {(control) => (
            <Textarea
              {...control}
              required
              maxLength={1200}
              rows={3}
              value={reason}
              onChange={(event) => onReasonChange(event.target.value)}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

export function AdvanceActions({
  advance,
  canClaim,
  canRecover,
}: AdvanceActionsProps): React.JSX.Element {
  const router = useRouter();
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [writeOffOpen, setWriteOffOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState(advance.outstandingNpr);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [writeOffKey, setWriteOffKey] = useState(() => crypto.randomUUID());

  const collectOpen = OPEN_COLLECT_KINDS.some((kind) => advance.openHandoffKinds.includes(kind));
  const outstanding = new Dec(advance.outstandingNpr).gt(0);

  async function settle() {
    const result = await settleWithClaimAction({ advanceId: advance.id });
    if (!result.ok) {
      toast.error(result.message);
      return false;
    }
    router.push(`/expenses/claims/${result.claimId}`);
    router.refresh();
    return true;
  }

  async function runConfirmed(
    action: () => Promise<{ ok: true } | { ok: false; message: string }>,
    successMessage: string,
  ) {
    const result = await action();
    if (!result.ok) {
      toast.error(result.message);
      return false;
    }
    toast.success(successMessage);
    router.refresh();
    return true;
  }

  async function submitReasonForm<T extends { ok: true } | { ok: false; message: string }>(
    event: FormEvent<HTMLFormElement>,
    run: () => Promise<T>,
    onSuccess: (result: Extract<T, { ok: true }>) => void,
    successMessage: string,
  ) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    try {
      const result = await run();
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      onSuccess(result as Extract<T, { ok: true }>);
      setReason('');
      setMessage(null);
      toast.success(successMessage);
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <div className={styles.formActions}>
      {canClaim && advance.status === 'disbursed' ? (
        <Button onClick={() => void settle()}>Settle with a claim</Button>
      ) : null}
      {advance.status === 'disbursed' && outstanding && !collectOpen && (canClaim || canRecover) ? (
        <ConfirmDialog
          trigger={<Button variant="secondary">Request refund</Button>}
          title="Request a refund?"
          description={`${nprText(advance.outstandingNpr)} will be collected from you by Finance.`}
          confirmLabel="Request refund"
          onConfirm={() =>
            runConfirmed(
              () => requestRefundAction({ id: advance.id, expectedVersion: advance.version }),
              'Refund requested.',
            )
          }
        />
      ) : null}
      {canRecover && advance.overdue && !collectOpen ? (
        <ReasonDialog
          open={recoveryOpen}
          onOpenChange={setRecoveryOpen}
          onOpen={() => {
            setMessage(null);
            setReason('');
          }}
          formId="advance-recovery-form"
          triggerLabel="Send to recovery"
          title="Send to recovery"
          submitLabel="Send to recovery"
          pending={pending}
          message={message}
          reason={reason}
          onReasonChange={setReason}
          onSubmit={(event) =>
            submitReasonForm(
              event,
              () =>
                sendToRecoveryAction({ id: advance.id, expectedVersion: advance.version, reason }),
              () => setRecoveryOpen(false),
              'Sent to payroll recovery.',
            )
          }
        />
      ) : null}
      {canRecover && advance.writeOffEnabled && advance.status === 'disbursed' && outstanding ? (
        <ReasonDialog
          open={writeOffOpen}
          onOpenChange={setWriteOffOpen}
          onOpen={() => {
            setAmount(advance.outstandingNpr);
            setReason('');
            setMessage(null);
          }}
          formId="advance-write-off-form"
          triggerLabel="Write off"
          title="Write off advance"
          submitLabel="Write off"
          tone="destructive"
          pending={pending}
          message={message}
          reason={reason}
          onReasonChange={setReason}
          extraFields={
            <Field label="Amount (NPR)">
              {(control) => (
                <MoneyInput
                  {...control}
                  currency="NPR"
                  required
                  max={advance.outstandingNpr}
                  value={amount}
                  onValueChange={setAmount}
                />
              )}
            </Field>
          }
          onSubmit={(event) =>
            submitReasonForm(
              event,
              () =>
                writeOffAction({
                  id: advance.id,
                  expectedVersion: advance.version,
                  amountNpr: amount,
                  reason,
                  key: writeOffKey,
                }),
              (result) => {
                setWriteOffOpen(false);
                setAmount(result.advance.outstandingNpr);
                setWriteOffKey(crypto.randomUUID());
              },
              'Written off.',
            )
          }
        />
      ) : null}
      {canClaim && ['draft', 'returned', 'submitted'].includes(advance.status) ? (
        <ConfirmDialog
          trigger={<Button variant="secondary">Cancel advance</Button>}
          title="Cancel this advance?"
          confirmLabel="Cancel advance"
          destructive
          onConfirm={() =>
            runConfirmed(
              () => cancelAdvanceAction({ id: advance.id, expectedVersion: advance.version }),
              'Advance cancelled.',
            )
          }
        />
      ) : null}
    </div>
  );
}

export function ClaimAdvanceLink({
  claimId,
  expectedVersion,
  advanceId,
  advanceNumber,
  advances,
}: {
  claimId: string;
  expectedVersion: number;
  advanceId: string | null;
  advanceNumber: string | null;
  advances: readonly TravelAdvanceDto[];
}): React.JSX.Element {
  const router = useRouter();
  const [selected, setSelected] = useState(advanceId ?? '');
  const [linkMessage, setLinkMessage] = useState<string | null>(null);
  const [linkPending, setLinkPending] = useState(false);

  async function saveLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (linkPending) return;
    setLinkPending(true);
    try {
      const result = await linkClaimAdvanceAction({
        claimId,
        expectedVersion,
        advanceId: selected || null,
      });
      if (!result.ok) {
        setLinkMessage(result.message);
        return;
      }
      setLinkMessage(null);
      toast.success('Travel advance saved.');
      router.refresh();
    } finally {
      setLinkPending(false);
    }
  }

  return (
    <Panel title="Travel advance">
      <p>
        {advanceNumber && advanceId ? (
          <Link href={`/expenses/advances/${advanceId}`}>{advanceNumber}</Link>
        ) : (
          'None'
        )}
      </p>
      <form noValidate onSubmit={(event) => void saveLink(event)} className={styles.line}>
        {linkMessage ? (
          <Alert tone="error" role="alert">
            {linkMessage}
          </Alert>
        ) : null}
        <Field label="Link an advance">
          {(control) => (
            <Select
              {...control}
              value={selected}
              options={[
                { value: '', label: 'No advance' },
                ...advances.map((item) => ({
                  value: item.id,
                  label: `${item.number}: ${item.destination}`,
                })),
              ]}
              onChange={(event) => setSelected(event.target.value)}
            />
          )}
        </Field>
        <Button type="submit" disabled={linkPending}>
          Save
        </Button>
      </form>
    </Panel>
  );
}
