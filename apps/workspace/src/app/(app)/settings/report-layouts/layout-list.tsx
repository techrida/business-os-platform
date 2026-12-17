'use client';

import type { ReportLayoutDto, ReportLayoutKind } from '@bos/contracts';
import Link from 'next/link';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ExampleBadge } from '@/components/ui/example-badge';
import { Field, Input, Select } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';

import { IDLE, type ActionState } from '../action-state';
import { createLayoutAction } from './actions';

const GROUPS: readonly { kind: ReportLayoutKind; title: string }[] = [
  { kind: 'profit_and_loss', title: 'Profit and loss' },
  { kind: 'balance_sheet', title: 'Balance sheet' },
  { kind: 'cash_flow', title: 'Cash flow' },
];

function statusLabel(status: ReportLayoutDto['status']): string {
  return status === 'active' ? 'Active' : status === 'retired' ? 'Retired' : 'Draft';
}

function NewLayoutForm({
  kind,
  layouts,
  idempotencyKey,
}: {
  kind: ReportLayoutKind;
  layouts: readonly ReportLayoutDto[];
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState(createLayoutAction, IDLE);
  const [key, setKey] = useState(idempotencyKey);
  const [handled, setHandled] = useState<ActionState>(IDLE);
  const [name, setName] = useState('');
  const [copyFromId, setCopyFromId] = useState('');
  if (handled !== state) {
    setHandled(state);
    if (state.fields?.idempotencyKey) setKey(state.fields.idempotencyKey);
  }
  const options = layouts
    .filter((layout) => layout.kind === kind)
    .map((layout) => ({ value: layout.id, label: `${layout.name} (${layout.layoutNo})` }));

  return (
    <form noValidate action={formAction} style={{ display: 'grid', gap: 12 }}>
      <input type="hidden" name="idempotencyKey" value={key} />
      <input type="hidden" name="kind" value={kind} />
      <Field label="Name">
        {(control) => (
          <Input
            {...control}
            name="name"
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <Field label="Start from">
        {(control) => (
          <Select
            {...control}
            name="copyFromId"
            value={copyFromId}
            onChange={(event) => setCopyFromId(event.target.value)}
            options={[{ value: '', label: 'Built-in template' }, ...options]}
          />
        )}
      </Field>
      {state.status === 'error' ? (
        <Alert tone="error" role="alert">
          {state.message}
        </Alert>
      ) : null}
      <Button type="submit" disabled={pending}>
        New layout
      </Button>
    </form>
  );
}

export function LayoutList({
  layouts,
  canEdit,
  selectedId,
  idempotencyKeys,
}: {
  layouts: readonly ReportLayoutDto[];
  canEdit: boolean;
  selectedId: string | null;
  idempotencyKeys: Readonly<Record<ReportLayoutKind, string>>;
}) {
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {GROUPS.map((group) => {
        const rows = layouts.filter((layout) => layout.kind === group.kind);
        return (
          <Panel key={group.kind} title={group.title}>
            {rows.length === 0 ? (
              <p>No layouts yet.</p>
            ) : (
              <Table caption={`${group.title} layouts`} minWidth={560}>
                <thead>
                  <tr>
                    <Th>Name</Th>
                    <Th>Number</Th>
                    <Th>Status</Th>
                    <Th>Reviewed</Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((layout) => (
                    <tr
                      key={layout.id}
                      aria-current={layout.id === selectedId ? 'true' : undefined}
                    >
                      <Td>
                        <Link href={`/settings/report-layouts?layout=${layout.id}`}>
                          {layout.name}
                        </Link>
                      </Td>
                      <Td>{layout.layoutNo}</Td>
                      <Td>{statusLabel(layout.status)}</Td>
                      <Td>
                        <ExampleBadge reviewed={!layout.isExample} />
                        {layout.isExample ? null : 'Reviewed'}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {canEdit ? (
              <div style={{ marginTop: 16 }}>
                <NewLayoutForm
                  kind={group.kind}
                  layouts={layouts}
                  idempotencyKey={idempotencyKeys[group.kind]}
                />
              </div>
            ) : null}
          </Panel>
        );
      })}
    </div>
  );
}
