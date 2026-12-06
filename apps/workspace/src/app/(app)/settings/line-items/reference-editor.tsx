'use client';
import { useId, useState, type FormEvent } from 'react';
import { formatHsCode } from '@bos/contracts/constants';
import type { loadCatalog } from '@/lib/api-master-data';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { Table, Th, Td } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { saveReference } from './actions';
import { lists, newestFirst, requiredFor, type List } from './model';
import styles from './editor.module.css';

type Catalog = Awaited<ReturnType<typeof loadCatalog>>;
type FieldName = (typeof lists)[List]['fields'][number];
type Row = { id: string; version: number; display?: string } & Partial<
  Record<FieldName, string | null>
>;
const labels = {
  title: 'Title',
  code: 'Code',
  description: 'Description',
  hsCode: 'HS code',
  unit: 'Unit',
};
const examples = {
  title: 'Network switch',
  code: '8517.62',
  description: 'Network switching equipment',
  hsCode: '8517.62',
  unit: 'pcs',
};
function label(list: List, key: FieldName) {
  return key === 'code' ? (list === 'units' ? 'Unit' : 'HS code') : labels[key];
}
function useWrite() {
  const [pending, setPending] = useState(false);
  async function run(params: Record<string, string>, data = new FormData()) {
    for (const [key, value] of Object.entries(params)) data.set(key, value);
    setPending(true);
    try {
      const result = await saveReference(data);
      if (result.kind === 'ok') toast.success(result.message);
      else if (result.kind !== 'duplicate') toast.error(result.message);
      return result;
    } catch {
      const message = 'Could not save the change. Try again.';
      toast.error(message);
      return { kind: 'error', message } as const;
    } finally {
      setPending(false);
    }
  }
  return { run, pending };
}
function EntryForm({
  list,
  row,
  close,
  formId,
  write,
}: {
  list: List;
  row?: Row;
  close?: () => void;
  formId?: string;
  write?: ReturnType<typeof useWrite>;
}) {
  const localWrite = useWrite();
  const { pending, run } = write ?? localWrite;
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const missing: Partial<Record<FieldName, string>> = {};
    for (const key of lists[list].fields) {
      const value = data.get(key);
      if (key !== 'hsCode' && (typeof value !== 'string' || !value.trim())) {
        missing[key] = 'Enter a ' + label(list, key).toLowerCase() + '.';
      }
    }
    setErrors(missing);
    if (Object.keys(missing).length) return;
    const result = await run(
      {
        table: list,
        op: row ? 'edit' : 'add',
        id: row?.id ?? '',
        version: String(row?.version ?? ''),
      },
      data,
    );
    if (result.kind === 'duplicate') setErrors({ [lists[list].fields[0]]: result.message });
    if (result.kind === 'ok') {
      form.reset();
      close?.();
    }
    if (result.kind === 'stale') close?.();
  }
  return (
    <form noValidate id={formId} onSubmit={(event) => void submit(event)} className={styles.form}>
      {lists[list].fields.map((key) => (
        <Field key={key} label={label(list, key)} optional={key === 'hsCode'} error={errors[key]}>
          {(control) => (
            <Input
              {...control}
              name={key}
              required={key !== 'hsCode'}
              defaultValue={row?.[key] ?? ''}
              placeholder={list === 'units' ? 'pcs' : examples[key]}
              maxLength={
                key === 'title'
                  ? 500
                  : key === 'description'
                    ? 300
                    : list === 'units' || key === 'unit'
                      ? 20
                      : undefined
              }
            />
          )}
        </Field>
      ))}
      {!row && (
        <Button type="submit" disabled={pending}>
          Add
        </Button>
      )}
    </form>
  );
}
function RowActions({ list, row }: { list: List; row: Row }) {
  const [editing, setEditing] = useState(false);
  const write = useWrite();
  const { run } = write;
  const formId = useId();
  const name = row.title ?? row.display ?? row.code;
  return (
    <div className={styles.actions}>
      <Dialog
        title={'Edit ' + name}
        footer={
          <Button type="submit" form={formId} disabled={write.pending}>
            Save
          </Button>
        }
        open={editing}
        onOpenChange={setEditing}
        trigger={
          <Button size="small" variant="secondary">
            Edit
          </Button>
        }
      >
        <EntryForm
          formId={formId}
          write={write}
          list={list}
          row={row}
          close={() => setEditing(false)}
        />
      </Dialog>
      <ConfirmDialog
        title={'Delete ' + name + '?'}
        description="This removes the entry from the list. Existing documents keep their saved values."
        destructive
        confirmLabel="Delete"
        trigger={
          <Button size="small" variant="secondary">
            Delete
          </Button>
        }
        onConfirm={async () =>
          (await run({ table: list, id: row.id, op: 'delete', version: String(row.version) }))
            .kind === 'ok'
        }
      />
    </div>
  );
}
function SuggestionActions({ id, title }: { id: string; title: string }) {
  const { run, pending } = useWrite();
  return (
    <div className={styles.actions}>
      <ConfirmDialog
        title={'Clear ' + title + '?'}
        description="Remove this suggestion from the list."
        destructive
        confirmLabel="Clear"
        trigger={
          <Button size="small" variant="secondary" disabled={pending}>
            Clear
          </Button>
        }
        onConfirm={async () => (await run({ table: 'suggestions', id, op: 'clear' })).kind === 'ok'}
      />
      <Button
        size="small"
        variant="secondary"
        disabled={pending}
        onClick={() => void run({ table: 'suggestions', id, op: 'promote' })}
      >
        Add
      </Button>
    </div>
  );
}
export function ReferenceEditor({
  catalog,
  mode,
  version,
}: {
  catalog: Catalog;
  mode: string;
  version: number | null;
}) {
  const { run, pending } = useWrite();
  return (
    <>
      <Panel title="HS requirement">
        <label className={styles.toggle}>
          <Checkbox
            checked={requiredFor(mode)}
            disabled={pending}
            onCheckedChange={(checked) =>
              void run({
                table: 'policy',
                required: String(checked),
                version: String(version ?? ''),
              })
            }
          />
          Require an HS code (4+ digits) on goods lines at issue (imported goods)
        </label>
      </Panel>
      {(Object.keys(lists) as List[]).map((list) => {
        const { label: title, fields } = lists[list];
        const rows: (Row & { createdAt: string })[] = catalog[list];
        return (
          <Panel title={title} key={list}>
            <EntryForm list={list} />
            <Table caption={title}>
              <thead>
                <tr>
                  {fields.map((key) => (
                    <Th key={key}>{label(list, key)}</Th>
                  ))}
                  <Th pinned>Actions</Th>
                </tr>
              </thead>
              <tbody>
                {newestFirst(rows).map((row) => (
                  <tr key={row.id}>
                    {fields.map((key) => (
                      <Td key={key}>
                        {key === 'code'
                          ? (row.display ?? row.code)
                          : key === 'hsCode' && row.hsCode
                            ? formatHsCode(row.hsCode)
                            : row[key]}
                      </Td>
                    ))}
                    <Td pinned>
                      <RowActions list={list} row={row} key={row.version} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Panel>
        );
      })}
      <Panel title="Suggestions">
        {catalog.suggestions.length === 0 ? (
          <p>No suggestions yet</p>
        ) : (
          <Table caption="Suggestions">
            <thead>
              <tr>
                <Th>Title</Th>
                <Th>HS code</Th>
                <Th>Unit</Th>
                <Th pinned>Actions</Th>
              </tr>
            </thead>
            <tbody>
              {newestFirst(catalog.suggestions).map((row) => (
                <tr key={row.id}>
                  <Td>{row.title}</Td>
                  <Td>{row.hsCode && formatHsCode(row.hsCode)}</Td>
                  <Td>{row.unit}</Td>
                  <Td pinned>
                    <SuggestionActions id={row.id} title={row.title} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </>
  );
}
