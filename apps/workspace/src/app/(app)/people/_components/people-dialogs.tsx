'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { EMPLOYMENT_TYPES } from '@bos/contracts';
import { EMPLOYMENT_TYPE_LABELS } from '@/components/people/labels/people';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog } from '@/components/ui/dialog';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';
import { IDLE } from '../../settings/action-state';
import { toast } from '@/components/ui/toast';
import {
  assignManagerAction,
  assignPositionAction,
  linkLoginAction,
  recordExitAction,
  rehireAction,
} from '../actions';
import type { ActionState } from '../../settings/action-state';

function useDialogAction(
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>,
) {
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
  return { state, formAction, pending, open, setOpen };
}

function ErrorNotice({ state }: { state: ActionState }) {
  return state.status === 'error' ? <p role="alert">{state.message}</p> : null;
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
  const { state, formAction, pending, open, setOpen } = useDialogAction(recordExitAction);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      locked={pending}
      title="Record exit"
      trigger={<Button variant="secondary">Record exit</Button>}
    >
      <form noValidate action={formAction}>
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="expectedVersion" value={version} />
        <Field label="Exit date">
          {(control) => (
            <DatePicker name="exitDate" defaultValue={today} validation="aria" {...control} />
          )}
        </Field>
        <Field label="Reason">
          {(control) => <Textarea name="exitReason" maxLength={500} {...control} />}
        </Field>
        <ErrorNotice state={state} />
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Save'}
        </Button>
      </form>
    </Dialog>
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
  const { state, formAction, pending, open, setOpen } = useDialogAction(assignManagerAction);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      locked={pending}
      title="Assign manager"
      trigger={<Button variant="secondary">Assign manager</Button>}
    >
      <form noValidate action={formAction}>
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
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
        <ErrorNotice state={state} />
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Save'}
        </Button>
      </form>
    </Dialog>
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
  const { state, formAction, pending, open, setOpen } = useDialogAction(assignPositionAction);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      locked={pending}
      title="Assign position"
      trigger={<Button variant="secondary">Assign position</Button>}
    >
      <form noValidate action={formAction}>
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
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
        <ErrorNotice state={state} />
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Save'}
        </Button>
      </form>
    </Dialog>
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
  const { state, formAction, pending, open, setOpen } = useDialogAction(linkLoginAction);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      locked={pending}
      title="Link login"
      trigger={<Button variant="secondary">Link login</Button>}
    >
      <form noValidate action={formAction}>
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="expectedVersion" value={version} />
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
        <ErrorNotice state={state} />
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Save'}
        </Button>
      </form>
    </Dialog>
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
  const { state, formAction, pending, open, setOpen } = useDialogAction(rehireAction);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      locked={pending}
      title="Rehire"
      trigger={<Button variant="secondary">Rehire</Button>}
    >
      <form noValidate action={formAction}>
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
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
        <ErrorNotice state={state} />
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Save'}
        </Button>
      </form>
    </Dialog>
  );
}
