'use client';

import type { ShiftAssignmentDto, ShiftDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { useActionState, useEffect, useState, useSyncExternalStore } from 'react';

import {
  createShiftAssignmentAction,
  updateShiftAssignmentAction,
} from '@/app/(app)/settings/people/shifts/actions';
import { IDLE, type ActionState } from '@/app/(app)/settings/action-state';
import { FormStatus } from '@/app/(app)/settings/ui';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog } from '@/components/ui/dialog';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Select } from '@/components/ui/field';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';

import { WEEKDAY_LABELS, WEEKDAY_ORDER, weekdayList } from '../labels/attendance-shifts';
import styles from './shifts.module.css';

export const ASSIGNMENT_FORM_ID = 'shift-assignment-form';

/** Sunday to Friday: Saturday is the weekend. */
const DEFAULT_DAYS: readonly number[] = [7, 1, 2, 3, 4, 5];

const noSubscription = () => () => {};
const readToday = () => kathmanduDateString(new Date());
const readTodayOnServer = () => '';

export interface ShiftAssignmentsProps {
  assignments: readonly ShiftAssignmentDto[];
  /** Active shifts only. */
  shifts: readonly ShiftDto[];
  employees: readonly EmployeeOption[];
}

export interface AssignmentFormProps {
  assignment?: ShiftAssignmentDto | undefined;
  shifts: readonly ShiftDto[];
  employees: readonly EmployeeOption[];
  onDone?: (() => void) | undefined;
}

export function AssignmentForm({
  assignment,
  shifts,
  employees,
  onDone,
}: AssignmentFormProps): React.JSX.Element {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    assignment ? updateShiftAssignmentAction : createShiftAssignmentAction,
    IDLE,
  );
  useEffect(() => {
    if (state.status === 'ok') onDone?.();
  }, [state, onDone]);

  const errors = state.fieldErrors ?? {};
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const ticked: readonly number[] =
    kept.weekdays !== undefined
      ? kept.weekdays.split(',').filter(Boolean).map(Number)
      : (assignment?.weekdays ?? DEFAULT_DAYS);
  // The browser's own day, computed after mount so the server and client markup agree.
  const today = useSyncExternalStore(noSubscription, readToday, readTodayOnServer);

  return (
    <form
      id={ASSIGNMENT_FORM_ID}
      aria-label={assignment ? 'Edit assignment' : 'Assign shift'}
      action={formAction}
      noValidate
    >
      {assignment ? (
        <>
          <input type="hidden" name="id" value={assignment.id} />
          <input type="hidden" name="expectedVersion" value={assignment.version} />
          <p className={styles.readOnly}>
            Person: {assignment.employee?.displayName ?? 'Everyone (default)'}
          </p>
          <p className={styles.readOnly}>Shift: {assignment.shiftName}</p>
          <p className={styles.readOnly}>
            To change the person or the shift, set a last day here and assign a new shift.
          </p>
        </>
      ) : (
        <>
          <Field
            label="Person"
            optional
            hint="Leave empty to make this the shift of everyone who has no shift of their own."
            error={errors.employeeId}
          >
            {(control) => (
              <EmployeePicker
                name="employeeId"
                employees={employees}
                placeholder="Everyone"
                labelledBy={control['aria-labelledby']}
                describedBy={control['aria-describedby']}
                defaultValue={kept.employeeId ?? ''}
              />
            )}
          </Field>
          <Field label="Shift" error={errors.shiftId}>
            {(control) => (
              <Select name="shiftId" required defaultValue={kept.shiftId ?? ''} {...control}>
                <option value="" disabled>
                  Choose a shift
                </option>
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </>
      )}
      <fieldset className={styles.weekdays}>
        <legend>Days</legend>
        {WEEKDAY_ORDER.map((iso) => {
          const id = `${ASSIGNMENT_FORM_ID}-day-${iso}`;
          return (
            <span key={iso} className={styles.weekday}>
              <Checkbox
                id={id}
                name="weekdays"
                value={String(iso)}
                defaultChecked={ticked.includes(iso)}
              />
              <label htmlFor={id}>{WEEKDAY_LABELS[iso]}</label>
            </span>
          );
        })}
      </fieldset>
      {errors.weekdays ? <p role="alert">{errors.weekdays}</p> : null}
      <Field label="From" error={errors.effectiveFrom}>
        {(control) => (
          <DatePicker
            {...control}
            name="effectiveFrom"
            defaultValue={kept.effectiveFrom ?? assignment?.effectiveFrom ?? today}
            required
            validation="aria"
            key={today}
          />
        )}
      </Field>
      <Field label="To" optional hint="Leave empty for no end." error={errors.effectiveTo}>
        {(control) => (
          <DatePicker
            {...control}
            name="effectiveTo"
            defaultValue={kept.effectiveTo ?? assignment?.effectiveTo ?? undefined}
            validation="aria"
          />
        )}
      </Field>
      <FormStatus state={state} pending={pending} />
    </form>
  );
}

function EditAssignmentButton({
  assignment,
  shifts,
  employees,
}: {
  assignment: ShiftAssignmentDto;
} & Pick<ShiftAssignmentsProps, 'shifts' | 'employees'>): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button
          variant="ghost"
          aria-label={`Edit assignment of ${assignment.employee?.displayName ?? 'everyone'}`}
        >
          Edit
        </Button>
      }
      title="Edit assignment"
      footer={
        <Button type="submit" form={ASSIGNMENT_FORM_ID}>
          Save
        </Button>
      }
    >
      <AssignmentForm
        assignment={assignment}
        shifts={shifts}
        employees={employees}
        onDone={() => {
          setOpen(false);
          toast.success('Assignment saved.');
        }}
      />
    </Dialog>
  );
}

export function ShiftAssignments({
  assignments,
  shifts,
  employees,
}: ShiftAssignmentsProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        trigger={
          <Button disabledReason={shifts.length === 0 ? 'Create a shift first' : undefined}>
            Assign shift
          </Button>
        }
        title="Assign shift"
        footer={
          <Button type="submit" form={ASSIGNMENT_FORM_ID}>
            Save
          </Button>
        }
      >
        <AssignmentForm
          shifts={shifts}
          employees={employees}
          onDone={() => {
            setOpen(false);
            toast.success('Shift assigned.');
          }}
        />
      </Dialog>
      {assignments.length === 0 ? (
        <EmptyState title="No one has a shift yet" headingLevel={3}>
          Assign a shift to everyone (leave the person empty) or to one person.
        </EmptyState>
      ) : (
        <Table caption="Shift assignments">
          <thead>
            <tr>
              <Th>Person</Th>
              <Th>Shift</Th>
              <Th>Days</Th>
              <Th>From</Th>
              <Th>To</Th>
              <Th align="end">
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {assignments.map((a) => (
              <tr key={a.id}>
                <Td>
                  {a.employee?.displayName ?? 'Everyone (default)'}
                  {a.employee ? <div>{a.employee.employeeNo}</div> : null}
                </Td>
                <Td>{a.shiftName}</Td>
                <Td>{weekdayList(a.weekdays)}</Td>
                <Td>{a.effectiveFrom}</Td>
                <Td>{a.effectiveTo ?? 'Open'}</Td>
                <Td align="end">
                  <EditAssignmentButton assignment={a} shifts={shifts} employees={employees} />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
