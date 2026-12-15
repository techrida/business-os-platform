'use client';

import {
  type ReportLayoutDetailDto,
  type ReportLayoutLineKind,
  type ReportLineSelector,
  type SaveReportLayoutLine,
} from '@bos/contracts';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input, Select } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';

import { IDLE } from '../action-state';
import { activateLayoutAction, saveLayoutAction } from './actions';

const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
const TYPE_LABEL: Record<(typeof ACCOUNT_TYPES)[number], string> = {
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expense',
};
const TAGS = ['operating', 'investing', 'financing', 'cash'] as const;
const KINDS: readonly { value: ReportLayoutLineKind; label: string }[] = [
  { value: 'accounts', label: 'Accounts' },
  { value: 'subtotal', label: 'Subtotal' },
  { value: 'formula', label: 'Formula' },
];

function toLines(layout: ReportLayoutDetailDto): SaveReportLayoutLine[] {
  return layout.lines.map((line) => ({
    lineNo: line.lineNo,
    label: line.label,
    parentLineNo: line.parentLineNo,
    kind: line.kind,
    selector: line.selector,
    sign: line.sign,
  }));
}

function readLines(value: string): number[] {
  return value
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((number) => Number.isInteger(number) && number > 0);
}

export function LayoutEditor({
  layout,
  canEdit,
  idempotencyKey,
}: {
  layout: ReportLayoutDetailDto;
  canEdit: boolean;
  idempotencyKey?: string;
}) {
  const [lines, setLines] = useState(() => toLines(layout));
  const [name, setName] = useState(layout.name);
  const [saveKey, setSaveKey] = useState(() => idempotencyKey ?? crypto.randomUUID());
  const [activateKey, setActivateKey] = useState(() => crypto.randomUUID());
  const [saveState, saveAction, saving] = useActionState(saveLayoutAction, IDLE);
  const [activateState, activateAction, activating] = useActionState(activateLayoutAction, IDLE);
  const readOnly = !canEdit || layout.status !== 'draft';

  if (saveState.fields?.idempotencyKey && saveState.fields.idempotencyKey !== saveKey) {
    setSaveKey(saveState.fields.idempotencyKey);
  }
  if (activateState.fields?.idempotencyKey && activateState.fields.idempotencyKey !== activateKey) {
    setActivateKey(activateState.fields.idempotencyKey);
  }

  const updateLine = (
    lineNo: number,
    update: (line: SaveReportLayoutLine) => SaveReportLayoutLine,
  ) => setLines((current) => current.map((line) => (line.lineNo === lineNo ? update(line) : line)));
  const updateSelector = (lineNo: number, selector: ReportLineSelector) =>
    updateLine(lineNo, (line) => ({ ...line, selector }));

  return (
    <Panel title={layout.name}>
      {readOnly ? (
        <Alert tone="info">
          Only a draft layout can be changed. Start a new layout from this one to change it.
        </Alert>
      ) : null}
      <form noValidate action={saveAction} style={{ display: 'grid', gap: 16 }}>
        <input type="hidden" name="id" value={layout.id} />
        <input type="hidden" name="expectedVersion" value={layout.version} />
        <input type="hidden" name="idempotencyKey" value={saveKey} />
        <input type="hidden" name="lines" value={JSON.stringify(lines)} />
        <Field label="Name">
          {(control) => (
            <Input
              {...control}
              name="name"
              value={name}
              maxLength={120}
              disabled={readOnly}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Table caption="Report layout lines" minWidth={1180}>
          <thead>
            <tr>
              <Th>No.</Th>
              <Th>Label</Th>
              <Th>Under line</Th>
              <Th>Kind</Th>
              <Th>Selection</Th>
              <Th>Sign</Th>
              <Th>Remove</Th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.lineNo}>
                <Td>{line.lineNo}</Td>
                <Td>
                  <Input
                    aria-label={`Line ${line.lineNo} label`}
                    value={line.label}
                    disabled={readOnly}
                    onChange={(event) =>
                      updateLine(line.lineNo, (current) => ({
                        ...current,
                        label: event.target.value,
                      }))
                    }
                  />
                </Td>
                <Td>
                  <Select
                    aria-label={`Line ${line.lineNo} parent`}
                    value={line.parentLineNo === null ? '' : String(line.parentLineNo)}
                    disabled={readOnly}
                    options={[
                      { value: '', label: 'None' },
                      ...lines
                        .filter((candidate) => candidate.lineNo < line.lineNo)
                        .map((candidate) => ({
                          value: String(candidate.lineNo),
                          label: `${candidate.lineNo} · ${candidate.label}`,
                        })),
                    ]}
                    onChange={(event) =>
                      updateLine(line.lineNo, (current) => ({
                        ...current,
                        parentLineNo: event.target.value === '' ? null : Number(event.target.value),
                      }))
                    }
                  />
                </Td>
                <Td>
                  <Select
                    aria-label={`Line ${line.lineNo} kind`}
                    value={line.kind}
                    disabled={readOnly}
                    options={KINDS}
                    onChange={(event) => {
                      const kind = event.target.value as ReportLayoutLineKind;
                      updateLine(line.lineNo, (current) => ({
                        ...current,
                        kind,
                        selector:
                          kind === 'accounts'
                            ? { types: ['asset'] }
                            : kind === 'subtotal'
                              ? { lines: [] }
                              : { formula: '' },
                      }));
                    }}
                  />
                </Td>
                <Td>
                  {line.kind === 'accounts' ? (
                    <div style={{ display: 'grid', gap: 8, minWidth: 280 }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                        {ACCOUNT_TYPES.map((type) => (
                          <label
                            key={type}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <Checkbox
                              aria-label={TYPE_LABEL[type]}
                              checked={line.selector.types?.includes(type) ?? false}
                              disabled={readOnly}
                              onCheckedChange={(checked) => {
                                const next = new Set(line.selector.types ?? []);
                                if (checked) next.add(type);
                                else next.delete(type);
                                const { types: _types, ...rest } = line.selector;
                                updateSelector(line.lineNo, {
                                  ...rest,
                                  ...(next.size
                                    ? { types: [...next] as Array<(typeof ACCOUNT_TYPES)[number]> }
                                    : {}),
                                });
                              }}
                            />
                            {TYPE_LABEL[type]}
                          </label>
                        ))}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <Input
                          aria-label={`Line ${line.lineNo} codes from`}
                          placeholder="Codes from"
                          value={line.selector.codeFrom ?? ''}
                          disabled={readOnly}
                          onChange={(event) => {
                            const { codeFrom: _codeFrom, ...rest } = line.selector;
                            updateSelector(line.lineNo, {
                              ...rest,
                              ...(event.target.value ? { codeFrom: event.target.value } : {}),
                            });
                          }}
                        />
                        <Input
                          aria-label={`Line ${line.lineNo} codes to`}
                          placeholder="Codes to"
                          value={line.selector.codeTo ?? ''}
                          disabled={readOnly}
                          onChange={(event) => {
                            const { codeTo: _codeTo, ...rest } = line.selector;
                            updateSelector(line.lineNo, {
                              ...rest,
                              ...(event.target.value ? { codeTo: event.target.value } : {}),
                            });
                          }}
                        />
                      </div>
                      <Input
                        aria-label={`Line ${line.lineNo} codes`}
                        placeholder="Codes, comma separated"
                        value={line.selector.codes?.join(', ') ?? ''}
                        disabled={readOnly}
                        onChange={(event) => {
                          const codes = event.target.value
                            .split(',')
                            .map((code) => code.trim())
                            .filter(Boolean);
                          const { codes: _codes, ...rest } = line.selector;
                          updateSelector(line.lineNo, {
                            ...rest,
                            ...(codes.length ? { codes } : {}),
                          });
                        }}
                      />
                      <Select
                        aria-label={`Line ${line.lineNo} cash flow tag`}
                        value={line.selector.cashFlowTag ?? ''}
                        disabled={readOnly}
                        options={[
                          { value: '', label: 'Any cash flow tag' },
                          ...TAGS.map((tag) => ({
                            value: tag,
                            label: tag[0]!.toUpperCase() + tag.slice(1),
                          })),
                        ]}
                        onChange={(event) =>
                          (() => {
                            const { cashFlowTag: _cashFlowTag, ...rest } = line.selector;
                            updateSelector(line.lineNo, {
                              ...rest,
                              ...(event.target.value
                                ? { cashFlowTag: event.target.value as (typeof TAGS)[number] }
                                : {}),
                            });
                          })()
                        }
                      />
                    </div>
                  ) : line.kind === 'subtotal' ? (
                    <Input
                      aria-label={`Line ${line.lineNo} lines`}
                      placeholder="Lines, comma separated"
                      value={line.selector.lines?.join(', ') ?? ''}
                      disabled={readOnly}
                      onChange={(event) => {
                        const lines = readLines(event.target.value);
                        updateSelector(line.lineNo, { lines });
                      }}
                    />
                  ) : (
                    <Input
                      aria-label={`Line ${line.lineNo} formula`}
                      placeholder="L1 - L2"
                      value={line.selector.formula ?? ''}
                      disabled={readOnly}
                      onChange={(event) =>
                        updateSelector(line.lineNo, { formula: event.target.value })
                      }
                    />
                  )}
                </Td>
                <Td>
                  <Select
                    aria-label={`Line ${line.lineNo} sign`}
                    value={String(line.sign)}
                    disabled={readOnly}
                    options={[
                      { value: '1', label: '+' },
                      { value: '-1', label: '−' },
                    ]}
                    onChange={(event) =>
                      updateLine(line.lineNo, (current) => ({
                        ...current,
                        sign: Number(event.target.value) as 1 | -1,
                      }))
                    }
                  />
                </Td>
                <Td>
                  {readOnly ? null : (
                    <Button
                      variant="tertiary"
                      type="button"
                      onClick={() =>
                        setLines((current) => current.filter((row) => row.lineNo !== line.lineNo))
                      }
                    >
                      Remove
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {saveState.status === 'error' ? (
          <Alert tone="error" role="alert">
            {saveState.message}
          </Alert>
        ) : null}
        {readOnly ? null : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <Button
              variant="secondary"
              type="button"
              onClick={() => {
                const lineNo =
                  (lines.reduce((max, line) => Math.max(max, line.lineNo), 0) || 0) + 10;
                setLines((current) => [
                  ...current,
                  {
                    lineNo,
                    label: '',
                    parentLineNo: null,
                    kind: 'accounts',
                    selector: {},
                    sign: 1,
                  },
                ]);
              }}
            >
              Add line
            </Button>
            <Button type="submit" disabled={saving}>
              Save
            </Button>
          </div>
        )}
      </form>
      {readOnly ? null : (
        <form noValidate action={activateAction} style={{ marginTop: 8 }}>
          <input type="hidden" name="id" value={layout.id} />
          <input type="hidden" name="expectedVersion" value={layout.version} />
          <input type="hidden" name="idempotencyKey" value={activateKey} />
          {activateState.status === 'error' ? (
            <Alert tone="error" role="alert">
              {activateState.message}
            </Alert>
          ) : null}
          <Button variant="secondary" type="submit" disabled={activating}>
            Activate
          </Button>
        </form>
      )}
    </Panel>
  );
}
