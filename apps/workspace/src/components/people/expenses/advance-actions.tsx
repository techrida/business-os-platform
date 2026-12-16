'use client';

import type { TravelAdvanceDto } from '@bos/contracts';
import { Dec } from '@bos/locale';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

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
  today: string;
}

const OPEN_COLLECT_KINDS = ['advance_refund_due', 'advance_payroll_recovery'] as const;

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

  async function refund() {
    const result = await requestRefundAction({ id: advance.id, expectedVersion: advance.version });
    if (!result.ok) {
      toast.error(result.message);
      return false;
    }
    toast.success('Refund requested.');
    router.refresh();
    return true;
  }

  async function cancel() {
    const result = await cancelAdvanceAction({ id: advance.id, expectedVersion: advance.version });
    if (!result.ok) {
      toast.error(result.message);
      return false;
    }
    toast.success('Advance cancelled.');
    router.refresh();
    return true;
  }

  async function submitRecovery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    try {
      const result = await sendToRecoveryAction({
        id: advance.id,
        expectedVersion: advance.version,
        reason,
      });
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      setRecoveryOpen(false);
      setReason('');
      setMessage(null);
      toast.success('Sent to payroll recovery.');
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  async function submitWriteOff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    try {
      const result = await writeOffAction({
        id: advance.id,
        expectedVersion: advance.version,
        amountNpr: amount,
        reason,
        key: writeOffKey,
      });
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      setWriteOffOpen(false);
      setReason('');
      setAmount(result.advance.outstandingNpr);
      setWriteOffKey(crypto.randomUUID());
      setMessage(null);
      toast.success('Written off.');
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
          onConfirm={refund}
        />
      ) : null}
      {canRecover && advance.overdue && !collectOpen ? (
        <Dialog
          open={recoveryOpen}
          onOpenChange={setRecoveryOpen}
          trigger={
            <Button
              variant="secondary"
              onClick={() => {
                setMessage(null);
                setReason('');
              }}
            >
              Send to recovery
            </Button>
          }
          title="Send to recovery"
          footer={
            <>
              <Button variant="secondary" onClick={() => setRecoveryOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" form="advance-recovery-form" disabled={pending}>
                Send to recovery
              </Button>
            </>
          }
          locked={pending}
        >
          <form
            id="advance-recovery-form"
            noValidate
            onSubmit={(event) => void submitRecovery(event)}
            className={styles.line}
          >
            {message ? (
              <Alert tone="error" role="alert">
                {message}
              </Alert>
            ) : null}
            <Field label="Reason">
              {(control) => (
                <Textarea
                  {...control}
                  required
                  maxLength={1200}
                  rows={3}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              )}
            </Field>
          </form>
        </Dialog>
      ) : null}
      {canRecover && advance.writeOffEnabled && advance.status === 'disbursed' && outstanding ? (
        <Dialog
          open={writeOffOpen}
          onOpenChange={setWriteOffOpen}
          trigger={
            <Button
              variant="secondary"
              onClick={() => {
                setAmount(advance.outstandingNpr);
                setReason('');
                setMessage(null);
              }}
            >
              Write off
            </Button>
          }
          title="Write off advance"
          footer={
            <>
              <Button variant="secondary" onClick={() => setWriteOffOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" form="advance-write-off-form" disabled={pending}>
                Write off
              </Button>
            </>
          }
          tone="destructive"
          locked={pending}
        >
          <form
            id="advance-write-off-form"
            noValidate
            onSubmit={(event) => void submitWriteOff(event)}
            className={styles.line}
          >
            {message ? (
              <Alert tone="error" role="alert">
                {message}
              </Alert>
            ) : null}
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
            <Field label="Reason">
              {(control) => (
                <Textarea
                  {...control}
                  required
                  maxLength={1200}
                  rows={3}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              )}
            </Field>
          </form>
        </Dialog>
      ) : null}
      {canClaim && ['draft', 'returned', 'submitted'].includes(advance.status) ? (
        <ConfirmDialog
          trigger={<Button variant="secondary">Cancel advance</Button>}
          title="Cancel this advance?"
          confirmLabel="Cancel advance"
          destructive
          onConfirm={cancel}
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
