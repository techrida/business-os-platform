'use client';

import {
  basisPointsToPercent,
  WITHHOLDING_APPLIES_TO,
  type WithholdingAppliesTo,
  type WithholdingCodeDto,
} from '@bos/contracts';
import { useState, useTransition, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { ExampleBadge } from '@/components/ui/example-badge';
import { Field, type FieldControlProps, Input, Select } from '@/components/ui/field';
import { PercentInput } from '@/components/ui/number-input';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';

import styles from '../_components/settings.module.css';
import type { ActionState } from '../action-state';
import admin from '../admin.module.css';
import tax from './tax.module.css';
import {
  addWithholdingCodeAction,
  changeWithholdingCodeAction,
  retireWithholdingCodeAction,
  type WithholdingCodeChangeInput,
} from './withholding-actions';

const RATE_SCALE = 2;

const APPLIES_LABEL: Record<WithholdingAppliesTo, string> = {
  receivable: 'Customer receipts',
  payable: 'Vendor bills',
  both: 'Both',
};

const IN_USE_HINT =
  'This code is on documents already. To change its rate, retire it and add a new period.';

/**
 * The withholding (TDS) codes table on Settings > Tax (F20): one row per period, in the order the API sends (code,
 * then start date). Finance, Accountant and the Founder add a code, change one, or retire one from tomorrow. A
 * period already on documents keeps its rate, applies-to and start date.
 */
export function WithholdingCodesManager({
  codes,
  today,
}: {
  codes: readonly WithholdingCodeDto[];
  today: string;
}) {
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<WithholdingCodeDto | null>(null);
  const [retiring, setRetiring] = useState<WithholdingCodeDto | null>(null);

  return (
    <div className={tax.manager}>
      <div className={tax.head}>
        <p className={tax.hint}>
          A code still at 0% is a placeholder until an accountant gives the rate. A rate on
          documents already cannot change: retire the code and add a new period.
        </p>
        <Button variant="secondary" size="small" onClick={() => setAdding(true)}>
          Add
        </Button>
      </div>

      {codes.length === 0 ? (
        <EmptyState title="No withholding codes yet" headingLevel={3}>
          Add the first one.
        </EmptyState>
      ) : (
        <Table caption="Withholding codes" className={admin.local ?? ''}>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Code</Th>
              <Th>Applies to</Th>
              <Th align="end">Rate</Th>
              <Th>From</Th>
              <Th>Until</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {codes.map((row) => {
              const ended = row.effectiveTo !== null && row.effectiveTo <= today;
              return (
                <tr key={row.id}>
                  <Th scope="row" className={admin.rowHead}>
                    {row.name} <ExampleBadge reviewed={!row.isExample} />
                  </Th>
                  <Td>{row.code}</Td>
                  <Td>{APPLIES_LABEL[row.appliesTo]}</Td>
                  <Td align="end">{`${basisPointsToPercent(row.rateBp)}%`}</Td>
                  <Td>{row.effectiveFrom}</Td>
                  <Td>{row.effectiveTo ?? <span className={styles.muted}>No end date</span>}</Td>
                  <Td nowrap>
                    {ended ? null : (
                      <span className={tax.rowActions}>
                        <Button variant="ghost" size="small" onClick={() => setChanging(row)}>
                          Change<span className="sr-only"> {row.code}</span>
                        </Button>
                        {row.effectiveFrom <= today ? (
                          <Button variant="ghost" size="small" onClick={() => setRetiring(row)}>
                            Retire<span className="sr-only"> {row.code}</span>
                          </Button>
                        ) : null}
                      </span>
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}

      {adding ? <AddWithholdingCodeDialog today={today} onClose={() => setAdding(false)} /> : null}
      {changing ? (
        <ChangeWithholdingCodeDialog
          row={changing}
          today={today}
          onClose={() => setChanging(null)}
        />
      ) : null}
      {retiring ? (
        <RetireWithholdingCodeDialog row={retiring} onClose={() => setRetiring(null)} />
      ) : null}
    </div>
  );
}

/** Runs one action: a toast says what happened, and the dialog closes only when it worked. */
function useRun(onDone: () => void) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (action: () => Promise<ActionState>) => {
    startTransition(async () => {
      try {
        const state = await action();
        if (state.status === 'error') {
          setError(state.message);
          return;
        }
        toast.success(state.message);
        onDone();
      } catch {
        setError('That change could not be saved. Try again.');
      }
    });
  };
  return { pending, error, setError, run };
}

function FormError({ message }: { message: string | null }) {
  return (
    <p className={styles.fieldError} role="alert">
      {message ?? ''}
    </p>
  );
}

function AppliesToSelect({
  control,
  value,
  onChange,
  disabled,
}: {
  control: FieldControlProps;
  value: WithholdingAppliesTo;
  onChange: (value: WithholdingAppliesTo) => void;
  disabled?: boolean;
}) {
  return (
    <Select
      {...control}
      name="appliesTo"
      value={value}
      disabled={disabled === true}
      onChange={(e) => onChange(e.currentTarget.value as WithholdingAppliesTo)}
    >
      {WITHHOLDING_APPLIES_TO.map((option) => (
        <option key={option} value={option}>
          {APPLIES_LABEL[option]}
        </option>
      ))}
    </Select>
  );
}

function AddWithholdingCodeDialog({ today, onClose }: { today: string; onClose: () => void }) {
  const [key] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [appliesTo, setAppliesTo] = useState<WithholdingAppliesTo>('payable');
  const [rate, setRate] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const { pending, error, run } = useRun(onClose);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    run(() =>
      addWithholdingCodeAction({ code: code.trim(), name, appliesTo, rate, effectiveFrom }, key),
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Add withholding code"
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form="add-withholding-code"
            disabled={pending}
            aria-busy={pending || undefined}
          >
            {pending ? 'Adding…' : 'Add'}
          </Button>
        </>
      }
    >
      <form id="add-withholding-code" className={tax.form} noValidate onSubmit={submit}>
        <Field label="Name">
          {(c) => (
            <Input {...c} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          )}
        </Field>
        <Field label="Code">
          {(c) => (
            <Input
              {...c}
              value={code}
              maxLength={20}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
          )}
        </Field>
        <Field label="Applies to">
          {(c) => <AppliesToSelect control={c} value={appliesTo} onChange={setAppliesTo} />}
        </Field>
        <Field label="Rate">
          {(c) => <PercentInput {...c} scale={RATE_SCALE} value={rate} onValueChange={setRate} />}
        </Field>
        <Field label="In use from">
          {(c) => (
            <DatePicker
              {...c}
              value={effectiveFrom}
              min={today}
              onChange={setEffectiveFrom}
              required
            />
          )}
        </Field>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

function ChangeWithholdingCodeDialog({
  row,
  today,
  onClose,
}: {
  row: WithholdingCodeDto;
  today: string;
  onClose: () => void;
}) {
  const shownRate = basisPointsToPercent(row.rateBp);
  const [key] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(row.name);
  const [appliesTo, setAppliesTo] = useState<WithholdingAppliesTo>(row.appliesTo);
  const [rate, setRate] = useState(shownRate);
  const [effectiveFrom, setEffectiveFrom] = useState(row.effectiveFrom);
  const { pending, error, run } = useRun(onClose);
  const locked = row.inUse;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    // Only what differs from the row: a code on documents refuses a rate change even when it is the same rate.
    const input: WithholdingCodeChangeInput = {
      ...(name !== row.name ? { name } : {}),
      ...(appliesTo !== row.appliesTo ? { appliesTo } : {}),
      ...(rate !== shownRate ? { rate } : {}),
      ...(effectiveFrom !== row.effectiveFrom ? { effectiveFrom } : {}),
      expectedVersion: row.version,
    };
    run(() => changeWithholdingCodeAction(row.id, input, key));
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Change ${row.code}`}
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form="change-withholding-code"
            disabled={pending}
            aria-busy={pending || undefined}
          >
            {pending ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <form id="change-withholding-code" className={tax.form} noValidate onSubmit={submit}>
        <Field label="Name">
          {(c) => (
            <Input {...c} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          )}
        </Field>
        <Field label="Applies to">
          {(c) => (
            <AppliesToSelect
              control={c}
              value={appliesTo}
              onChange={setAppliesTo}
              disabled={locked}
            />
          )}
        </Field>
        <Field label="Rate" hint={locked ? IN_USE_HINT : undefined}>
          {(c) => (
            <PercentInput
              {...c}
              scale={RATE_SCALE}
              value={rate}
              disabled={locked}
              onValueChange={setRate}
            />
          )}
        </Field>
        <Field label="In use from">
          {(c) => (
            <DatePicker
              {...c}
              value={effectiveFrom}
              min={today}
              disabled={locked}
              onChange={setEffectiveFrom}
              required
            />
          )}
        </Field>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

function RetireWithholdingCodeDialog({
  row,
  onClose,
}: {
  row: WithholdingCodeDto;
  onClose: () => void;
}) {
  const [key] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Retire ${row.code}?`}
      description={`${row.code} stops applying after today. Documents that already use it keep it.`}
      confirmLabel="Retire code"
      destructive
      onConfirm={async () => {
        const state = await retireWithholdingCodeAction(row.id, row.version, key);
        if (state.status === 'error') {
          setError(state.message);
          return false;
        }
        toast.success(state.message);
        onClose();
        return true;
      }}
    >
      <FormError message={error} />
    </ConfirmDialog>
  );
}
