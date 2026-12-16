'use client';

import {
  STOCK_ADJUSTMENT_REASON_CODES,
  STOCK_OPENING_CASES,
  type StockAdjustmentReasonCode,
  type StockAdjustmentView,
  type StockOpeningCase,
} from '@bos/contracts';
import { useActionState, useRef, useState, type JSX } from 'react';

import { ItemPicker, type ItemPickerOption } from '@/components/supply/item-picker';
import { SerialEntry } from '@/components/supply/serial-entry';
import { SerialPicker } from '@/components/supply/serial-picker';
import { LocationPicker, WarehousePicker } from '@/components/supply/warehouse-picker';
import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { Combobox, useExclusiveOpen } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { MoneyInput, QuantityInput } from '@/components/ui/number-input';
import { Panel } from '@/components/ui/panel';

import { createAdjustmentAction, updateAdjustmentAction } from '../actions';
import {
  ADJUSTMENTS_PATH,
  STOCK_ADJUSTMENT_REASON_LABEL,
  STOCK_OPENING_CASE_LABEL,
  isValueOnly,
  movementDirection,
  quantityText,
  serialCount,
} from '../_lib/model';
import type { AdjustmentFormState } from '../actions';
import { LegacySerialsDialog } from './legacy-serials-dialog';
import styles from '../adjustments.module.css';

export interface AdjustmentFormProps {
  expenseAccounts: { id: string; code: string; name: string }[];
  initial?: StockAdjustmentView | undefined;
  idempotencyKey: string;
}

interface DraftLine {
  key: string;
  item: ItemPickerOption | null;
  locationId: string;
  batchNo: string;
  quantity: string;
  direction: 'increase' | 'decrease';
  unitValue: string;
  value: string;
  openingCase: string;
  expenseAccountId: string;
  serialNos: string[];
}

const REASON_LABEL = STOCK_ADJUSTMENT_REASON_LABEL;
const CASE_LABEL = STOCK_OPENING_CASE_LABEL;

function emptyLine(key: string): DraftLine {
  return {
    key,
    item: null,
    locationId: '',
    batchNo: '',
    quantity: '',
    direction: 'increase',
    unitValue: '',
    value: '',
    openingCase: '',
    expenseAccountId: '',
    serialNos: [],
  };
}

function lineFromView(
  key: string,
  line: StockAdjustmentView['lines'][number],
  reasonCode: StockAdjustmentReasonCode,
): DraftLine {
  const signed = line.quantityDelta;
  const negative = signed.startsWith('-');
  const quantity = negative ? signed.slice(1) : signed;
  return {
    key,
    item: {
      id: line.itemId,
      code: line.itemCode,
      name: line.itemName,
      itemType: 'stock',
      tracking: line.tracking,
      unitCode: line.unitCode,
    },
    locationId: line.locationId ?? '',
    batchNo: line.batchNo ?? '',
    quantity: quantityText(quantity === '0' ? '' : quantity),
    direction:
      (reasonCode === 'count_variance' || reasonCode === 'correction') && negative
        ? 'decrease'
        : 'increase',
    unitValue: line.unitValueNpr ?? '',
    value: line.valueNpr ?? '',
    openingCase: line.openingCase ?? '',
    expenseAccountId: line.expenseAccountId ?? '',
    serialNos: line.serialNos,
  };
}

function distinctCapabilities(reasonCode: StockAdjustmentReasonCode, openingCase: string): boolean {
  return (
    reasonCode === 'opening_balance' &&
    (openingCase === 'billed_expensed' || openingCase === 'unbilled_used')
  );
}

export function AdjustmentForm({
  expenseAccounts,
  initial,
  idempotencyKey,
}: AdjustmentFormProps): JSX.Element {
  const action = initial ? updateAdjustmentAction : createAdjustmentAction;
  const [state, formAction, pending] = useActionState<AdjustmentFormState, FormData>(action, {
    key: idempotencyKey,
  });
  const errors = state.fieldErrors ?? {};
  const [reason, setReason] = useState<StockAdjustmentReasonCode>(initial?.reasonCode ?? 'found');
  const [warehouseId, setWarehouseId] = useState(initial?.warehouseId ?? '');
  const [occurredOn, setOccurredOn] = useState(initial?.occurredOn ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const nextLine = useRef((initial?.lines.length ?? 0) + 1);
  const [lines, setLines] = useState<DraftLine[]>(() =>
    initial && initial.lines.length > 0
      ? initial.lines.map((line, index) =>
          lineFromView(`line-${index + 1}`, line, initial.reasonCode),
        )
      : [emptyLine('line-1')],
  );
  const [dialogLine, setDialogLine] = useState<string | null>(null);
  const picker = useExclusiveOpen();

  function updateLine(key: string, change: Partial<DraftLine>) {
    setLines((current) =>
      current.map((line) => (line.key === key ? { ...line, ...change } : line)),
    );
  }

  function changeReason(next: StockAdjustmentReasonCode) {
    setReason(next);
    setLines((current) =>
      current.map((line) => {
        const valueOnly = isValueOnly(
          next,
          line.openingCase === '' ? null : (line.openingCase as StockOpeningCase),
        );
        return {
          ...line,
          openingCase: next === 'opening_balance' ? line.openingCase : '',
          expenseAccountId:
            next === 'opening_balance' && distinctCapabilities(next, line.openingCase)
              ? line.expenseAccountId
              : '',
          ...(valueOnly
            ? { locationId: '', batchNo: '', serialNos: [], quantity: '', unitValue: '' }
            : {}),
        };
      }),
    );
  }

  function changeOpeningCase(key: string, openingCase: string) {
    updateLine(key, {
      openingCase,
      ...(openingCase === 'unbilled_used'
        ? { locationId: '', batchNo: '', serialNos: [], quantity: '', unitValue: '' }
        : { value: '' }),
      ...(!distinctCapabilities('opening_balance', openingCase) ? { expenseAccountId: '' } : {}),
    });
  }

  const accountOptions = expenseAccounts.map((account) => ({
    id: account.id,
    label: `${account.code} ${account.name}`,
  }));

  return (
    <form action={formAction} noValidate>
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {initial ? (
        <>
          <input type="hidden" name="adjustmentId" value={initial.id} />
          <input type="hidden" name="expectedVersion" value={initial.version} />
        </>
      ) : null}
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      {errors.form ? <p role="alert">{errors.form}</p> : null}
      <Panel title="Adjustment details">
        <div className={styles.lineGrid}>
          <Field label="Reason" error={errors.reasonCode}>
            {(control) => (
              <Select
                {...control}
                name="reasonCode"
                value={reason}
                onChange={(event) => changeReason(event.target.value as StockAdjustmentReasonCode)}
                disabled={pending}
              >
                {STOCK_ADJUSTMENT_REASON_CODES.map((code) => (
                  <option key={code} value={code}>
                    {REASON_LABEL[code]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Warehouse" error={errors.warehouseId}>
            {() => (
              <WarehousePicker
                name="warehouseId"
                value={warehouseId || null}
                onChange={(next) => {
                  setWarehouseId(next ?? '');
                  setLines((current) =>
                    current.map((line) => ({ ...line, locationId: '', serialNos: [] })),
                  );
                }}
                disabled={pending}
              />
            )}
          </Field>
          <Field label="Date" optional error={errors.occurredOn}>
            {(control) => (
              <DatePicker
                {...control}
                name="occurredOn"
                value={occurredOn}
                onChange={setOccurredOn}
                disabled={pending}
              />
            )}
          </Field>
          <Field label="Note" optional error={errors.note}>
            {(control) => (
              <Textarea
                {...control}
                name="note"
                value={note}
                maxLength={1000}
                rows={3}
                onChange={(event) => setNote(event.target.value)}
                disabled={pending}
              />
            )}
          </Field>
        </div>
      </Panel>
      <Panel title="Lines">
        {errors.lines ? <p role="alert">{errors.lines}</p> : null}
        <div style={{ display: 'grid', gap: 16 }}>
          {lines.map((line, index) => {
            const prefix = `lines.${index}`;
            const openingCase = line.openingCase as StockOpeningCase | '';
            const valueOnly = isValueOnly(reason, openingCase === '' ? null : openingCase);
            const direction = movementDirection(
              reason,
              openingCase === '' ? null : openingCase,
              line.quantity,
            );
            const needsAccount = distinctCapabilities(reason, line.openingCase);
            const lineErrors = {
              itemId: errors[`${prefix}.itemId`],
              locationId: errors[`${prefix}.locationId`],
              batchNo: errors[`${prefix}.batchNo`],
              quantityDelta: errors[`${prefix}.quantityDelta`],
              unitValueNpr: errors[`${prefix}.unitValueNpr`],
              valueNpr: errors[`${prefix}.valueNpr`],
              openingCase: errors[`${prefix}.openingCase`],
              expenseAccountId: errors[`${prefix}.expenseAccountId`],
              serialNos: errors[`${prefix}.serialNos`],
            };
            return (
              <fieldset key={line.key} className={styles.line}>
                <legend>Line {index + 1}</legend>
                {valueOnly ? (
                  <input type="hidden" name={`${prefix}.quantityDelta`} value="0" />
                ) : null}
                <div className={styles.lineGrid}>
                  <div>
                    <ItemPicker
                      name={`${prefix}.itemId`}
                      value={line.item?.id ?? null}
                      only="stock"
                      label="Item"
                      disabled={pending}
                      onChange={(_id, item) =>
                        updateLine(line.key, { item, serialNos: [], batchNo: '' })
                      }
                    />
                    {lineErrors.itemId ? <p role="alert">{lineErrors.itemId}</p> : null}
                  </div>
                  {!valueOnly ? (
                    <div>
                      <LocationPicker
                        name={`${prefix}.locationId`}
                        warehouseId={warehouseId || null}
                        kinds={['storage', 'quarantine']}
                        value={line.locationId || null}
                        label="Location"
                        disabled={pending}
                        onChange={(locationId) =>
                          updateLine(line.key, {
                            locationId: locationId ?? '',
                            serialNos: [],
                          })
                        }
                      />
                      {lineErrors.locationId ? <p role="alert">{lineErrors.locationId}</p> : null}
                    </div>
                  ) : null}
                  {!valueOnly && line.item?.tracking === 'batch' ? (
                    <Field label="Batch number" error={lineErrors.batchNo}>
                      {(control) => (
                        <Input
                          {...control}
                          name={`${prefix}.batchNo`}
                          value={line.batchNo}
                          maxLength={100}
                          disabled={pending}
                          onChange={(event) =>
                            updateLine(line.key, { batchNo: event.target.value })
                          }
                        />
                      )}
                    </Field>
                  ) : null}
                  {reason === 'opening_balance' ? (
                    <Field label="Opening case" error={lineErrors.openingCase}>
                      {(control) => (
                        <Select
                          {...control}
                          name={`${prefix}.openingCase`}
                          value={line.openingCase}
                          disabled={pending}
                          onChange={(event) => changeOpeningCase(line.key, event.target.value)}
                        >
                          <option value="">Choose an opening case</option>
                          {STOCK_OPENING_CASES.map((value) => (
                            <option key={value} value={value}>
                              {CASE_LABEL[value]}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  ) : null}
                  {!valueOnly ? (
                    <>
                      {reason === 'count_variance' || reason === 'correction' ? (
                        <Field label="Change">
                          {(control) => (
                            <Select
                              {...control}
                              name={`${prefix}.direction`}
                              value={line.direction}
                              disabled={pending}
                              onChange={(event) =>
                                updateLine(line.key, {
                                  direction: event.target.value as 'increase' | 'decrease',
                                })
                              }
                            >
                              <option value="increase">Increase</option>
                              <option value="decrease">Decrease</option>
                            </Select>
                          )}
                        </Field>
                      ) : null}
                      <Field label="Quantity change" error={lineErrors.quantityDelta}>
                        {(control) => (
                          <QuantityInput
                            {...control}
                            name={`${prefix}.quantityDelta`}
                            value={line.quantity}
                            disabled={pending}
                            onValueChange={(quantity) => updateLine(line.key, { quantity })}
                          />
                        )}
                      </Field>
                    </>
                  ) : null}
                  {!valueOnly && direction === 'increase' ? (
                    <Field label="Unit value" error={lineErrors.unitValueNpr}>
                      {(control) => (
                        <MoneyInput
                          {...control}
                          name={`${prefix}.unitValueNpr`}
                          value={line.unitValue}
                          currency="NPR"
                          disabled={pending}
                          onValueChange={(value) => updateLine(line.key, { unitValue: value })}
                        />
                      )}
                    </Field>
                  ) : null}
                  {valueOnly ? (
                    <Field label="Value" error={lineErrors.valueNpr}>
                      {(control) => (
                        <MoneyInput
                          {...control}
                          name={`${prefix}.valueNpr`}
                          value={line.value}
                          currency="NPR"
                          min="0.01"
                          disabled={pending}
                          onValueChange={(value) => updateLine(line.key, { value })}
                        />
                      )}
                    </Field>
                  ) : null}
                  {needsAccount ? (
                    <Field label="Expense account" error={lineErrors.expenseAccountId}>
                      {(control) => (
                        <>
                          <input
                            type="hidden"
                            name={`${prefix}.expenseAccountId`}
                            value={line.expenseAccountId}
                          />
                          <Combobox
                            {...control}
                            options={accountOptions}
                            value={line.expenseAccountId}
                            onChange={(id) => updateLine(line.key, { expenseAccountId: id })}
                            open={picker.isOpen(`expense-${index}`)}
                            onOpenChange={(open) => picker.setOpen(`expense-${index}`, open)}
                            placeholder="Search by code or name"
                            emptyText="No active expense accounts."
                            noMatchText="No account matches."
                            disabled={pending}
                          />
                        </>
                      )}
                    </Field>
                  ) : null}
                </div>
                {!valueOnly && line.item?.tracking === 'serial' && direction !== 'none' ? (
                  <fieldset style={{ border: 0, padding: 0 }}>
                    <legend>Serials</legend>
                    {direction === 'increase' ? (
                      <>
                        <SerialEntry
                          name={`${prefix}.serialNos`}
                          count={serialCount(line.quantity)}
                          value={line.serialNos}
                          disabled={pending}
                          onChange={(serialNos) => updateLine(line.key, { serialNos })}
                        />
                        {reason === 'opening_balance' ? (
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={pending}
                            onClick={() => setDialogLine(line.key)}
                          >
                            Pick from earlier receipts
                          </Button>
                        ) : null}
                      </>
                    ) : (
                      <SerialPicker
                        name={`${prefix}.serialNos`}
                        itemId={line.item.id}
                        locationId={line.locationId || null}
                        count={serialCount(line.quantity)}
                        value={line.serialNos}
                        disabled={pending}
                        onChange={(serialNos) => updateLine(line.key, { serialNos })}
                      />
                    )}
                    {lineErrors.serialNos ? <p role="alert">{lineErrors.serialNos}</p> : null}
                  </fieldset>
                ) : null}
                {lines.length > 1 ? (
                  <div style={{ marginTop: 12 }}>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={pending}
                      onClick={() =>
                        setLines((current) => current.filter((item) => item.key !== line.key))
                      }
                    >
                      Remove line
                    </Button>
                  </div>
                ) : null}
              </fieldset>
            );
          })}
          <Button
            type="button"
            variant="secondary"
            disabled={pending || lines.length >= 500}
            onClick={() => {
              const key = `line-${nextLine.current}`;
              nextLine.current += 1;
              setLines((current) => [...current, emptyLine(key)]);
            }}
          >
            Add line
          </Button>
        </div>
      </Panel>
      <div className={styles.actions}>
        <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
          {pending ? 'Saving…' : 'Save draft'}
        </Button>
        <LinkButton
          variant="ghost"
          href={
            initial ? `${ADJUSTMENTS_PATH}/${encodeURIComponent(initial.id)}` : ADJUSTMENTS_PATH
          }
        >
          Cancel
        </LinkButton>
      </div>
      {lines.map((line) =>
        dialogLine === line.key ? (
          <LegacySerialsDialog
            key={line.key}
            open
            onClose={() => setDialogLine((current) => (current === line.key ? null : current))}
            already={line.serialNos}
            onPick={(serialNos) =>
              updateLine(line.key, {
                serialNos: [
                  ...line.serialNos,
                  ...serialNos.filter(
                    (serialNo) =>
                      !line.serialNos.some(
                        (existing) => existing.toLowerCase() === serialNo.toLowerCase(),
                      ),
                  ),
                ],
              })
            }
          />
        ) : null,
      )}
    </form>
  );
}
