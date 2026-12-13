'use client';

import type { EmployeeDocumentTypeDto, EmployeeDocumentVisibility } from '@bos/contracts';
import { useActionState, useEffect, useId, useRef } from 'react';
import { useRouter } from 'next/navigation';

import { IDLE, type ActionState } from '@/app/(app)/settings/action-state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { Stack } from '@/components/ui/stack';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';

import { createDocumentTypeAction, updateDocumentTypeAction } from './actions';
import { EMPLOYEE_DOCUMENT_VISIBILITY_LABELS, RETENTION_CLASS_LABELS } from './labels';

const VISIBILITIES: readonly EmployeeDocumentVisibility[] = ['shared_with_employee', 'hr_only'];
const RETENTION_CLASSES = ['employment_file', 'medical', 'identity'] as const;

export function DocumentTypesDialog({ types }: { types: readonly EmployeeDocumentTypeDto[] }) {
  return (
    <Dialog
      trigger={
        <Button variant="secondary" aria-haspopup="dialog">
          Manage types
        </Button>
      }
      title="Document types"
      size="large"
      footer={
        <DialogClose asChild>
          <Button variant="secondary">Close</Button>
        </DialogClose>
      }
    >
      <Stack gap="large">
        {types.length === 0 ? (
          <p>No document types are available.</p>
        ) : (
          <Table caption="Document types" minWidth={760}>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Visibility</Th>
                <Th>Tracks expiry</Th>
                <Th>Retention</Th>
                <Th>Status</Th>
                <Th pinned>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {types.map((type) => (
                <DocumentTypeRow key={type.id} type={type} />
              ))}
            </tbody>
          </Table>
        )}
        <CreateDocumentTypeForm />
      </Stack>
    </Dialog>
  );
}

function CreateDocumentTypeForm() {
  const [state, formAction, pending] = useActionState(createDocumentTypeAction, IDLE);
  const formId = useId();
  const router = useRouter();
  const announced = useRef<ActionState | null>(null);

  useEffect(() => {
    if (pending || state.status === 'idle' || announced.current === state) return;
    announced.current = state;
    if (state.status === 'ok') {
      toast.success(state.message);
      router.refresh();
    } else {
      toast.error(state.message);
    }
  }, [pending, router, state]);

  return (
    <section aria-labelledby={`${formId}-heading`}>
      <h3 id={`${formId}-heading`}>Add type</h3>
      <form id={formId} action={formAction} noValidate>
        <Stack gap="medium">
          {state.status === 'error' ? (
            <Alert tone="error" role="alert">
              {state.message}
            </Alert>
          ) : null}
          <Field label="Name">
            {(control) => <Input {...control} name="name" required maxLength={120} />}
          </Field>
          <Field label="Visibility">
            {(control) => (
              <Select name="defaultVisibility" required {...control}>
                <option value="">Choose visibility</option>
                {VISIBILITIES.map((visibility) => (
                  <option key={visibility} value={visibility}>
                    {EMPLOYEE_DOCUMENT_VISIBILITY_LABELS[visibility]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Retention">
            {(control) => (
              <Select name="retentionClass" required {...control}>
                <option value="">Choose retention class</option>
                {RETENTION_CLASSES.map((retentionClass) => (
                  <option key={retentionClass} value={retentionClass}>
                    {RETENTION_CLASS_LABELS[retentionClass]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <label>
            <Checkbox name="tracksExpiry" value="on" aria-label="Tracks expiry" />
            Tracks expiry
          </label>
          <Button type="submit" form={formId} disabled={pending} aria-busy={pending || undefined}>
            Add type
          </Button>
        </Stack>
      </form>
    </section>
  );
}

function DocumentTypeRow({ type }: { type: EmployeeDocumentTypeDto }) {
  const editFormId = useId();
  const retireFormId = useId();
  const [state, formAction, pending] = useActionState(updateDocumentTypeAction, IDLE);
  const router = useRouter();
  const announced = useRef<ActionState | null>(null);

  useEffect(() => {
    if (pending || state.status === 'idle' || announced.current === state) return;
    announced.current = state;
    if (state.status === 'ok') {
      toast.success(state.message);
      router.refresh();
    } else {
      toast.error(state.message);
    }
  }, [pending, router, state]);

  return (
    <>
      <tr>
        <Td>
          <Field label={`Name for ${type.name}`}>
            {(control) => (
              <Input
                {...control}
                form={editFormId}
                name="name"
                defaultValue={type.name}
                required
                maxLength={120}
                disabled={type.status === 'retired'}
              />
            )}
          </Field>
        </Td>
        <Td>
          <Field label={`Default visibility for ${type.name}`}>
            {(control) => (
              <Select
                {...control}
                form={editFormId}
                name="defaultVisibility"
                defaultValue={type.defaultVisibility}
                required
                disabled={type.status === 'retired'}
              >
                {VISIBILITIES.map((visibility) => (
                  <option key={visibility} value={visibility}>
                    {EMPLOYEE_DOCUMENT_VISIBILITY_LABELS[visibility]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </Td>
        <Td>
          <label>
            <Checkbox
              form={editFormId}
              name="tracksExpiry"
              value="on"
              defaultChecked={type.tracksExpiry}
              aria-label={`Tracks expiry for ${type.name}`}
              disabled={type.status === 'retired'}
            />
          </label>
        </Td>
        <Td>
          <Field label={`Retention class for ${type.name}`}>
            {(control) => (
              <Select
                {...control}
                form={editFormId}
                name="retentionClass"
                defaultValue={type.retentionClass}
                required
                disabled={type.status === 'retired'}
              >
                {RETENTION_CLASSES.map((retentionClass) => (
                  <option key={retentionClass} value={retentionClass}>
                    {RETENTION_CLASS_LABELS[retentionClass]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </Td>
        <Td>
          {type.isDefault ? <span>Default, please confirm</span> : null}
          {type.status === 'retired' ? 'Retired' : 'Active'}
        </Td>
        <Td pinned>
          <form id={editFormId} action={formAction} noValidate>
            <input type="hidden" name="id" value={type.id} />
            <input type="hidden" name="expectedVersion" value={type.version} />
          </form>
          <form id={retireFormId} action={formAction} noValidate>
            <input type="hidden" name="id" value={type.id} />
            <input type="hidden" name="expectedVersion" value={type.version} />
            <input type="hidden" name="status" value="retired" />
          </form>
          <Button
            type="submit"
            form={editFormId}
            size="small"
            variant="secondary"
            disabled={pending || type.status === 'retired'}
          >
            Save
          </Button>
          {type.status === 'active' ? (
            <Button
              type="submit"
              form={retireFormId}
              size="small"
              variant="secondary"
              disabled={pending}
            >
              Retire
            </Button>
          ) : null}
        </Td>
      </tr>
      {state.status === 'error' ? (
        <tr>
          <Td colSpan={6}>
            <Alert tone="error" role="alert">
              {state.message}
            </Alert>
          </Td>
        </tr>
      ) : null}
    </>
  );
}
