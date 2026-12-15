'use client';

import {
  STOCK_ISSUE_PURPOSES,
  type IssueProjectOption,
  type StockIssuePurpose,
} from '@bos/contracts';
import { useActionState, useRef, useState } from 'react';

import { useFocusOnProblem } from '@/components/p2/quotations/action-dialog';
import { ItemPicker, type ItemPickerOption } from '@/components/supply/item-picker';
import { LocationPicker } from '@/components/supply/warehouse-picker';
import { SerialPicker } from '@/components/supply/serial-picker';
import { Alert } from '@/components/ui/alert';
import { Radio, RadioGroup } from '@/components/ui/checkbox';
import { Button, LinkButton } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Textarea } from '@/components/ui/field';
import { QuantityInput } from '@/components/ui/number-input';
import { Panel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';

import type { ActionState } from '../../../procurement/orders/_lib/state';
import { createStockIssueAction } from '../actions';
import { ISSUE_PURPOSE_LABEL, ISSUES_PATH, serialCount } from '../_lib/model';
import styles from './issue-form.module.css';

interface Row {
  key: string;
}

interface LineState {
  itemId: string | null;
  item: ItemPickerOption | null;
  locationId: string | null;
  quantity: string;
  batchNo: string;
  serials: string[];
}

const blankLine = (): LineState => ({
  itemId: null,
  item: null,
  locationId: null,
  quantity: '',
  batchNo: '',
  serials: [],
});

export function IssueForm({
  warehouses,
  departments,
  costCenters,
  projects,
  defaults,
  today,
  idempotencyKey,
}: {
  warehouses: readonly { id: string; code: string; name: string; isDefault: boolean }[];
  departments: readonly { id: string; name: string }[];
  costCenters: readonly { id: string; code: string; name: string }[];
  projects: readonly IssueProjectOption[];
  defaults: { projectId?: string };
  today: string;
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    createStockIssueAction,
    { key: idempotencyKey },
  );
  const [purpose, setPurpose] = useState<StockIssuePurpose>('project');
  const [projectId, setProjectId] = useState(defaults.projectId ?? '');
  const [departmentId, setDepartmentId] = useState('');
  const [costCenterId, setCostCenterId] = useState('');
  const defaultWarehouse =
    warehouses.find((warehouse) => warehouse.isDefault)?.id ?? warehouses[0]?.id ?? '';
  const [warehouseId, setWarehouseId] = useState(defaultWarehouse);
  const [occurredOn, setOccurredOn] = useState(today);
  const [reason, setReason] = useState('');
  const [rows, setRows] = useState<Row[]>([{ key: 'line-1' }]);
  const [lines, setLines] = useState<Record<string, LineState>>({ 'line-1': blankLine() });
  const nextRow = useRef(1);
  const wrapRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrapRef, summaryRef);
  const errors = state.errors ?? {};

  function updateLine(key: string, patch: Partial<LineState>) {
    setLines((current) => ({ ...current, [key]: { ...(current[key] ?? blankLine()), ...patch } }));
  }

  function addLine() {
    if (rows.length >= 50) return;
    nextRow.current += 1;
    const key = 'line-' + nextRow.current;
    setRows((current) => [...current, { key }]);
    setLines((current) => ({ ...current, [key]: blankLine() }));
  }

  function removeLine(key: string) {
    setRows((current) => (current.length > 1 ? current.filter((row) => row.key !== key) : current));
  }

  return (
    <div ref={wrapRef}>
      <form action={formAction} noValidate className={styles.form}>
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <input type="hidden" name="rowKeys" value={rows.map((row) => row.key).join(',')} />
        {state.error ? (
          <Alert ref={summaryRef} tabIndex={-1} tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
        {errors.form ? <p role="alert">{errors.form}</p> : null}
        <Panel title="Issue details">
          <Field label="Purpose" error={errors.purpose}>
            {(control) => (
              <RadioGroup
                {...control}
                aria-label="Purpose"
                name="purpose"
                value={purpose}
                onValueChange={(value) => setPurpose(value as StockIssuePurpose)}
              >
                {STOCK_ISSUE_PURPOSES.map((value) => (
                  <label key={value}>
                    <Radio value={value} /> {ISSUE_PURPOSE_LABEL[value]}
                  </label>
                ))}
              </RadioGroup>
            )}
          </Field>
          {purpose === 'project' ? (
            projects.length > 0 ? (
              <Field label="Project" error={errors.projectId}>
                {(control) => (
                  <Select
                    {...control}
                    name="projectId"
                    required
                    value={projectId}
                    onChange={(event) => setProjectId(event.target.value)}
                    options={[
                      { value: '', label: 'Choose a project' },
                      ...projects.map((project) => ({
                        value: project.id,
                        label: project.code + ' ' + project.name,
                      })),
                    ]}
                  />
                )}
              </Field>
            ) : (
              <>
                <input type="hidden" name="projectId" value="" />
                <p className="muted">No open project.</p>
              </>
            )
          ) : (
            <input type="hidden" name="projectId" value="" />
          )}
          <Field label="Department" error={errors.departmentId}>
            {(control) => (
              <Select
                {...control}
                name="departmentId"
                required
                value={departmentId}
                onChange={(event) => setDepartmentId(event.target.value)}
                options={[
                  { value: '', label: 'Choose a department' },
                  ...departments.map((department) => ({
                    value: department.id,
                    label: department.name,
                  })),
                ]}
              />
            )}
          </Field>
          <Field label="Cost centre" optional error={errors.costCenterId}>
            {(control) => (
              <Select
                {...control}
                name="costCenterId"
                value={costCenterId}
                onChange={(event) => setCostCenterId(event.target.value)}
                options={[
                  { value: '', label: 'None' },
                  ...costCenters.map((center) => ({
                    value: center.id,
                    label: center.code + ' ' + center.name,
                  })),
                ]}
              />
            )}
          </Field>
          <Field label="Warehouse" error={errors.warehouseId}>
            {(control) => (
              <Select
                {...control}
                name="warehouseId"
                required
                value={warehouseId}
                onChange={(event) => setWarehouseId(event.target.value)}
                options={[
                  { value: '', label: 'Choose a warehouse' },
                  ...warehouses.map((warehouse) => ({
                    value: warehouse.id,
                    label: warehouse.code + ' ' + warehouse.name,
                  })),
                ]}
              />
            )}
          </Field>
          <Field label="Date" error={errors.occurredOn}>
            {(control) => (
              <DatePicker
                {...control}
                name="occurredOn"
                value={occurredOn}
                onChange={setOccurredOn}
                required
              />
            )}
          </Field>
          <Field label="Reason" optional error={errors.reason}>
            {(control) => (
              <Textarea
                {...control}
                name="reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                maxLength={500}
              />
            )}
          </Field>
        </Panel>

        <Panel title="Issue lines">
          {rows.map(({ key }, index) => {
            const line = lines[key] ?? blankLine();
            return (
              <fieldset key={key} className={styles.line}>
                <legend>Line {index + 1}</legend>
                <Button
                  type="button"
                  variant="ghost"
                  hidden={rows.length === 1}
                  onClick={() => removeLine(key)}
                >
                  Remove
                </Button>
                <ItemPicker
                  name={'item.' + key}
                  only="stock"
                  label="Item"
                  value={line.itemId}
                  onChange={(itemId, item) => updateLine(key, { itemId, item, serials: [] })}
                />
                {errors[key + '.item'] ? <p role="alert">{errors[key + '.item']}</p> : null}
                <Field label="Location" error={errors[key + '.location']}>
                  {() => (
                    <LocationPicker
                      name={'location.' + key}
                      warehouseId={warehouseId || null}
                      kinds={['storage']}
                      value={line.locationId}
                      onChange={(locationId) => updateLine(key, { locationId, serials: [] })}
                    />
                  )}
                </Field>
                {line.item?.tracking === 'batch' ? (
                  <Field label="Batch number" error={errors[key + '.batch']}>
                    {(control) => (
                      <Input
                        {...control}
                        name={'batchNo.' + key}
                        value={line.batchNo}
                        onChange={(event) => updateLine(key, { batchNo: event.target.value })}
                        maxLength={100}
                      />
                    )}
                  </Field>
                ) : null}
                <Field label="Quantity" error={errors[key + '.qty']}>
                  {(control) => (
                    <QuantityInput
                      {...control}
                      name={'qty.' + key}
                      value={line.quantity}
                      onValueChange={(value) => updateLine(key, { quantity: value })}
                    />
                  )}
                </Field>
                {line.item?.tracking === 'serial' && line.itemId ? (
                  <Field label="Serial numbers" error={errors[key + '.serials']}>
                    {() => (
                      <SerialPicker
                        name={'serials.' + key}
                        itemId={line.itemId!}
                        locationId={line.locationId}
                        count={serialCount(line.quantity)}
                        value={line.serials}
                        onChange={(serials) => updateLine(key, { serials })}
                      />
                    )}
                  </Field>
                ) : null}
              </fieldset>
            );
          })}
          <Button
            type="button"
            variant="secondary"
            onClick={addLine}
            disabledReason={rows.length >= 50 ? 'An issue can have at most 50 lines.' : undefined}
          >
            Add line
          </Button>
        </Panel>
        <div className={styles.formActions}>
          <Button type="submit" name="intent" value="post">
            {pending ? 'Posting…' : 'Post issue'}
          </Button>
          <Button type="submit" name="intent" value="draft" variant="secondary">
            Save draft
          </Button>
          <LinkButton variant="ghost" href={ISSUES_PATH}>
            Cancel
          </LinkButton>
        </div>
      </form>
    </div>
  );
}
