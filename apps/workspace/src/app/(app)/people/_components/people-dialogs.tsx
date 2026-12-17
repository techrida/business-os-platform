'use client';

import { useActionState, useEffect, useRef, useState, type ReactNode } from 'react';
import { EMPLOYMENT_TYPES } from '@bos/contracts';
import { EMPLOYMENT_TYPE_LABELS } from '@/components/people/labels/people';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog } from '@/components/ui/dialog';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';
import { IDLE, type ActionState } from '../../settings/action-state';
import { toast } from '@/components/ui/toast';
import {
  assignManagerAction,
  assignPositionAction,
  linkLoginAction,
  recordExitAction,
  rehireAction,
} from '../actions';

function ActionDialog({
  title,
  action,
  employeeId,
  hidden,
  children,
}: {
  title: string;
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>;
  employeeId: string;
  hidden: readonly [string, string | number][];
  children: ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, IDLE);
  const [open, setOpen] = useState(false);
  const [handled, setHandled] = useState(state);
  const toasted = useRef<ActionState | null>(null);
  if (handled !== state) {
    setHandled(state);
    if (state.status === 'ok') setOpen(false);
  }
  useEffect(() => {
    if (state.status === 'ok' && toasted.current !== state) {
      toasted.current = state;
      toast.success(state.message);
    }
  }, [state]);

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      locked={pending}
      title={title}
      trigger={<Button variant="secondary">{title}</Button>}
    >
      <form noValidate action={formAction}>
        <input type="hidden" name="employeeId" value={employeeId} />
        {hidden.map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        {children}
        {state.status === 'error' ? <p role="alert">{state.message}</p> : null}
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Save'}
        </Button>
      </form>
    </Dialog>
  );
}

export function RecordExitDialog({
  employeeId,
  version,
  today,
}: {
  employeeId: string;
  version: number;
  today: string;
}) {
  return (
    <ActionDialog
      title="Record exit"
      action={recordExitAction}
      employeeId={employeeId}
      hidden={[['expectedVersion', version]]}
    >
      <Field label="Exit date">
        {(control) => (
          <DatePicker name="exitDate" defaultValue={today} validation="aria" {...control} />
        )}
      </Field>
      <Field label="Reason">
        {(control) => <Textarea name="exitReason" maxLength={500} {...control} />}
      </Field>
    </ActionDialog>
  );
}

export function AssignManagerDialog({
  employeeId,
  candidates,
  today,
  idempotencyKey,
}: {
  employeeId: string;
  candidates: readonly EmployeeOption[];
  today: string;
  idempotencyKey: string;
}) {
  return (
    <ActionDialog
      title="Assign manager"
      action={assignManagerAction}
      employeeId={employeeId}
      hidden={[['idempotencyKey', idempotencyKey]]}
    >
      <Field label="Manager">
        {(control) => (
          <EmployeePicker
            name="managerEmployeeId"
            employees={candidates}
            label="Manager"
            describedBy={control['aria-describedby']}
          />
        )}
      </Field>
      <Field label="From">
        {(control) => (
          <DatePicker name="effectiveFrom" defaultValue={today} validation="aria" {...control} />
        )}
      </Field>
    </ActionDialog>
  );
}

export function AssignPositionDialog({
  employeeId,
  positions,
  today,
  idempotencyKey,
}: {
  employeeId: string;
  positions: readonly { id: string; label: string }[];
  today: string;
  idempotencyKey: string;
}) {
  return (
    <ActionDialog
      title="Assign position"
      action={assignPositionAction}
      employeeId={employeeId}
      hidden={[['idempotencyKey', idempotencyKey]]}
    >
      <Field label="Position">
        {(control) => (
          <Select name="positionId" required {...control}>
            <option value="">Choose a position</option>
            {positions.map((position) => (
              <option key={position.id} value={position.id}>
                {position.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="From">
        {(control) => (
          <DatePicker name="effectiveFrom" defaultValue={today} validation="aria" {...control} />
        )}
      </Field>
      <label>
        <Checkbox name="isPrimary" defaultChecked />
        Primary position
      </label>
    </ActionDialog>
  );
}

export function LinkUserDialog({
  employeeId,
  version,
  logins,
}: {
  employeeId: string;
  version: number;
  logins: readonly MemberOption[];
}) {
  return (
    <ActionDialog
      title="Link login"
      action={linkLoginAction}
      employeeId={employeeId}
      hidden={[['expectedVersion', version]]}
    >
      <Field label="Login">
        {(control) => (
          <MemberPicker
            name="userId"
            people={logins}
            label="Login"
            describedBy={control['aria-describedby']}
          />
        )}
      </Field>
    </ActionDialog>
  );
}

export function RehireDialog({
  employeeId,
  today,
  idempotencyKey,
}: {
  employeeId: string;
  today: string;
  idempotencyKey: string;
}) {
  return (
    <ActionDialog
      title="Rehire"
      action={rehireAction}
      employeeId={employeeId}
      hidden={[['idempotencyKey', idempotencyKey]]}
    >
      <Field label="Employee number">
        {(control) => <Input name="employeeNo" required {...control} />}
      </Field>
      <Field label="Join date">
        {(control) => (
          <DatePicker name="joinDate" defaultValue={today} validation="aria" {...control} />
        )}
      </Field>
      <Field label="Employment type">
        {(control) => (
          <Select name="employmentType" defaultValue="permanent" {...control}>
            {EMPLOYMENT_TYPES.map((type) => (
              <option key={type} value={type}>
                {EMPLOYMENT_TYPE_LABELS[type]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <label>
        <Checkbox name="linkUser" defaultChecked />
        Keep the same login
      </label>
    </ActionDialog>
  );
}
