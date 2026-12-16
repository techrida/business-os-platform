'use client';

import type { SalaryStructureDto } from '@bos/contracts';
import { useState } from 'react';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input, Select } from '@/components/ui/field';
import { Table, Td, Th } from '@/components/ui/table';

import { createStructureAction, updateStructureAction } from '../../_lib/salary-actions';
import { initialSalaryFormState } from '../../_lib/salary-state';

export interface StructureManagerProps {
  structures: readonly SalaryStructureDto[];
  components: readonly { id: string; code: string; name: string }[];
  canWrite: boolean;
  idempotencyKey: string;
}

interface StructureFormProps {
  mode: 'create' | 'edit';
  structure?: SalaryStructureDto;
  components: readonly { id: string; code: string; name: string }[];
  keySeed: string;
}

function StructureForm({ mode, structure, components, keySeed }: StructureFormProps) {
  const editing = mode === 'edit' && structure !== undefined;
  const [name, setName] = useState(structure?.name ?? '');
  const [status, setStatus] = useState<'active' | 'retired'>(structure?.status ?? 'active');
  const [checked, setChecked] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      components.map((component) => [
        component.id,
        structure?.components.some((c) => c.componentId === component.id) ?? false,
      ]),
    ),
  );
  const [defaults, setDefaults] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      components.map((component) => [
        component.id,
        structure?.components.find((c) => c.componentId === component.id)?.defaultAmount ?? '',
      ]),
    ),
  );
  return (
    <TransactionFormDialog
      trigger={editing ? 'Edit' : 'New structure'}
      primary={!editing}
      title={editing ? `Edit ${structure.name}` : 'New salary structure'}
      description="A named list of payroll components with optional default amounts."
      submit="Save"
      successMessage="Salary structure saved"
      initial={initialSalaryFormState(keySeed)}
      action={editing ? updateStructureAction : createStructureAction}
      reloadHref="/payroll/structures"
    >
      {(state) => (
        <>
          {editing && structure !== undefined ? (
            <>
              <input type="hidden" name="id" value={structure.id} />
              <input type="hidden" name="expectedVersion" value={structure.version} />
            </>
          ) : null}
          <Field label="Name" error={state.errors?.name}>
            {(control) => (
              <Input
                {...control}
                name="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
              />
            )}
          </Field>
          {components.map((component, index) => (
            <div key={component.id} style={{ display: 'grid', gap: 8 }}>
              <Field
                label={`${component.code} ${component.name}`}
                error={state.errors?.[`component:${index}:componentId`]}
              >
                {(control) => (
                  <Checkbox
                    {...control}
                    name={`component:${index}:componentId`}
                    value={component.id}
                    checked={checked[component.id] ?? false}
                    onCheckedChange={(next) =>
                      setChecked((previous) => ({ ...previous, [component.id]: next }))
                    }
                  />
                )}
              </Field>
              <Field
                label="Default amount"
                optional
                error={state.errors?.[`component:${index}:defaultAmount`]}
              >
                {(control) => (
                  <Input
                    {...control}
                    name={`component:${index}:defaultAmount`}
                    inputMode="decimal"
                    value={defaults[component.id] ?? ''}
                    onChange={(event) =>
                      setDefaults((previous) => ({
                        ...previous,
                        [component.id]: event.target.value,
                      }))
                    }
                  />
                )}
              </Field>
            </div>
          ))}
          {editing ? (
            <Field label="Status" error={state.errors?.status}>
              {(control) => (
                <Select
                  {...control}
                  name="status"
                  value={status}
                  onChange={(event) =>
                    setStatus(event.target.value === 'retired' ? 'retired' : 'active')
                  }
                >
                  <option value="active">Active</option>
                  <option value="retired">Retired</option>
                </Select>
              )}
            </Field>
          ) : null}
        </>
      )}
    </TransactionFormDialog>
  );
}

export function StructureManager({
  structures,
  components,
  canWrite,
  idempotencyKey,
}: StructureManagerProps) {
  const codeOf = (componentId: string): string =>
    components.find((component) => component.id === componentId)?.code ?? componentId;
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {canWrite ? (
        <div>
          <StructureForm mode="create" components={components} keySeed={idempotencyKey} />
        </div>
      ) : null}
      {structures.length === 0 ? (
        <EmptyState title="No salary structures yet." />
      ) : (
        <Table caption="Salary structures">
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Components</Th>
              <Th>Status</Th>
              {canWrite ? <Th>Action</Th> : null}
            </tr>
          </thead>
          <tbody>
            {structures.map((structure, index) => (
              <tr key={structure.id}>
                <Td>{structure.name}</Td>
                <Td>{structure.components.map((c) => codeOf(c.componentId)).join(', ')}</Td>
                <Td>
                  <Badge tone={structure.status === 'active' ? 'success' : 'neutral'}>
                    {structure.status === 'active' ? 'Active' : 'Retired'}
                  </Badge>
                </Td>
                {canWrite ? (
                  <Td>
                    <StructureForm
                      mode="edit"
                      structure={structure}
                      components={components}
                      keySeed={`${idempotencyKey.slice(0, 32)}-${index}`}
                    />
                  </Td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
