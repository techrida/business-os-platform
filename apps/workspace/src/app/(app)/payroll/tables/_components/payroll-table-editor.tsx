'use client';

import type { PayrollTableDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Textarea } from '@/components/ui/field';
import { todayInKathmandu } from '@/components/settings/number-format';

import { ResettableDialog } from '../../_components/resettable-dialog';
import { nameValueLines } from '../../_lib/params';
import { idleState } from '../../_lib/state';
import { saveTableAction } from '../actions';

interface BandRow {
  from: string;
  to: string;
  rate: string;
  fixed: string;
}

function PayrollTableEditorForm({
  initial,
  onDoneClose,
}: {
  initial?: PayrollTableDto | undefined;
  onDoneClose: () => void;
}) {
  const [state, formAction, pending] = useActionState(saveTableAction, idleState);
  const [key] = useState(() => crypto.randomUUID());
  const [rows, setRows] = useState<BandRow[]>(() =>
    initial
      ? initial.rows.map((row) => ({
          from: row.from,
          to: row.to ?? '',
          rate: row.rate,
          fixed: row.fixed,
        }))
      : [{ from: '', to: '', rate: '', fixed: '' }],
  );
  const fields = state.status === 'error' ? state.fields : {};
  const done = state.status === 'done';
  const formId = initial ? `payroll-table-${initial.id}` : 'payroll-table-new';
  const band = (index: number, column: keyof BandRow, value: string) => {
    setRows((current) =>
      current.map((row, rowIndex) => (rowIndex === index ? { ...row, [column]: value } : row)),
    );
  };
  const hiddenRows = JSON.stringify(
    rows.map((row) => ({
      from: row.from,
      to: row.to === '' ? null : row.to,
      rate: row.rate,
      fixed: row.fixed,
    })),
  );
  return (
    <ResettableDialog
      triggerLabel={initial ? 'New version' : 'New band table'}
      title="Band table"
      intro="Saving adds a new dated version. The version before it, for the same key and the same people, ends on the new start date."
      formId={formId}
      submitLabel="Save table"
      pending={pending}
      done={done}
      onDoneClose={onDoneClose}
    >
      {done ? (
        <p role="status">{state.message}</p>
      ) : (
        <form noValidate id={formId} action={formAction} style={{ display: 'grid', gap: 16 }}>
          <input type="hidden" name="idempotencyKey" value={key} />
          <input type="hidden" name="rows" value={hiddenRows} />
          {state.status === 'error' ? (
            <Alert tone="error" role="alert">
              {state.message}
            </Alert>
          ) : null}
          <Field label="Key" error={fields.key}>
            {(control) => (
              <Input
                {...control}
                name="key"
                required
                readOnly={initial !== undefined}
                maxLength={40}
                defaultValue={initial?.key ?? ''}
              />
            )}
          </Field>
          <Field label="Starts on" error={fields.effectiveFrom}>
            {(control) => (
              <DatePicker
                {...control}
                name="effectiveFrom"
                required
                defaultValue={todayInKathmandu()}
                validation="aria"
              />
            )}
          </Field>
          <Field
            label="Applies to"
            hint="Leave empty for everyone, or one per line: name = value"
            error={fields.dimension}
          >
            {(control) => (
              <Textarea
                {...control}
                name="dimension"
                rows={2}
                defaultValue={nameValueLines(initial?.dimension ?? {})}
              />
            )}
          </Field>
          {fields.rows ? (
            <Alert tone="error" role="alert">
              {fields.rows}
            </Alert>
          ) : null}
          <div style={{ display: 'grid', gap: 12 }}>
            {rows.map((row, index) => (
              <div
                key={index}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
                  gap: 8,
                  alignItems: 'end',
                }}
              >
                <Field label="From">
                  {(control) => (
                    <Input
                      {...control}
                      value={row.from}
                      inputMode="decimal"
                      autoComplete="off"
                      onChange={(event) => band(index, 'from', event.currentTarget.value)}
                    />
                  )}
                </Field>
                <Field label="To">
                  {(control) => (
                    <Input
                      {...control}
                      value={row.to}
                      inputMode="decimal"
                      autoComplete="off"
                      onChange={(event) => band(index, 'to', event.currentTarget.value)}
                    />
                  )}
                </Field>
                <Field label="Rate %">
                  {(control) => (
                    <Input
                      {...control}
                      value={row.rate}
                      inputMode="decimal"
                      autoComplete="off"
                      onChange={(event) => band(index, 'rate', event.currentTarget.value)}
                    />
                  )}
                </Field>
                <Field label="Fixed">
                  {(control) => (
                    <Input
                      {...control}
                      value={row.fixed}
                      inputMode="decimal"
                      autoComplete="off"
                      onChange={(event) => band(index, 'fixed', event.currentTarget.value)}
                    />
                  )}
                </Field>
                {rows.length > 1 ? (
                  <Button
                    type="button"
                    variant="tertiary"
                    size="small"
                    onClick={() =>
                      setRows((current) => current.filter((_, rowIndex) => rowIndex !== index))
                    }
                  >
                    Remove
                  </Button>
                ) : null}
              </div>
            ))}
            <div>
              <Button
                type="button"
                variant="secondary"
                size="small"
                onClick={() =>
                  setRows((current) => [
                    ...current,
                    {
                      from: current[current.length - 1]?.to ?? '',
                      to: '',
                      rate: '',
                      fixed: '',
                    },
                  ])
                }
              >
                Add band
              </Button>
            </div>
          </div>
        </form>
      )}
    </ResettableDialog>
  );
}

export function PayrollTableEditor({ initial }: { initial?: PayrollTableDto }) {
  const [cycle, setCycle] = useState(0);
  return (
    <PayrollTableEditorForm
      key={cycle}
      initial={initial}
      onDoneClose={() => setCycle((c) => c + 1)}
    />
  );
}
