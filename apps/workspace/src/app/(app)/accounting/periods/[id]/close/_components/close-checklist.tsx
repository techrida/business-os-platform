'use client';

import type { CloseChecklistDto, PeriodCloseItemKey } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { useActionState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Checklist, type ChecklistItem } from '@/components/ui/checklist';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';
import type { PeriodFormState } from '@/app/(app)/accounting/periods/_lib/state';

import { signCloseItemAction, waiveCloseItemAction } from '../actions';

type Mode = 'sign' | 'waive';

export function CloseChecklist({
  checklist,
  canSign,
}: {
  checklist: CloseChecklistDto;
  canSign: boolean;
}) {
  const [open, setOpen] = useState<{ key: string; mode: Mode } | null>(null);
  const items: ChecklistItem[] = checklist.items.map((item) => ({
    key: item.key,
    label: item.label,
    state: item.state,
    ok: item.checkResult.ok,
    blockers: item.checkResult.blockers,
    detail: item.checkResult.detail,
    ...(item.checkResult.link ? { href: item.checkResult.link } : {}),
    waivable: item.waivable,
    ...(item.signedByName ? { signedBy: item.signedByName } : {}),
    ...(item.note ? { note: item.note } : {}),
  }));
  const current = open ? checklist.items.find((item) => item.key === open.key) : undefined;
  return (
    <>
      <Checklist
        items={items}
        readOnly={!canSign}
        onSign={(key) => setOpen({ key, mode: 'sign' })}
        onWaive={(key) => setOpen({ key, mode: 'waive' })}
      />
      {open && current ? (
        <ItemDialog
          key={`${open.mode}-${open.key}-${current.version}`}
          mode={open.mode}
          periodId={checklist.fiscalPeriodId}
          periodName={checklist.period.name}
          itemKey={current.key}
          label={current.label}
          version={current.version}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

function ItemDialog({
  mode,
  periodId,
  periodName,
  itemKey,
  label,
  version,
  onClose,
}: {
  mode: Mode;
  periodId: string;
  periodName: string;
  itemKey: PeriodCloseItemKey;
  label: string;
  version: number;
  onClose: () => void;
}) {
  const router = useRouter();
  const formId = useId();
  const [idemKey] = useState(() => crypto.randomUUID());
  const [state, formAction, pending] = useActionState<PeriodFormState, FormData>(
    mode === 'sign' ? signCloseItemAction : waiveCloseItemAction,
    { key: idemKey },
  );
  useEffect(() => {
    if (state.done) {
      toast.success(mode === 'sign' ? 'Item signed' : 'Item waived');
      onClose();
      router.refresh();
    }
  }, [state.done, mode, onClose, router]);
  const isSign = mode === 'sign';
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      title={isSign ? `Sign ${label}` : `Waive ${label}`}
      description={
        isSign
          ? `You confirm this item is done for ${periodName}.`
          : 'The item fails its check. Waiving it lets the month close anyway; your name and reason are kept.'
      }
      locked={pending}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" form={formId} disabled={pending}>
            {isSign ? 'Sign' : 'Waive'}
          </Button>
        </>
      }
    >
      <form id={formId} action={formAction} noValidate className="grid gap-4">
        <input type="hidden" name="periodId" value={periodId} />
        <input type="hidden" name="key" value={itemKey} />
        <input type="hidden" name="expectedVersion" value={version} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        {state.error ? (
          <Alert tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
        <Field label={isSign ? 'Note' : 'Reason'} optional={isSign} error={state.errors?.note}>
          {(control) => <Textarea {...control} name="note" maxLength={500} rows={3} />}
        </Field>
      </form>
    </Dialog>
  );
}
