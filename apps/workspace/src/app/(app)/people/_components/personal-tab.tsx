'use client';

import type { EmployeeDto } from '@bos/contracts';
import { useActionState, useEffect } from 'react';
import { EMPLOYEE_GENDER_LABELS } from '@/components/people/labels/people';
import { FactList } from '@/components/ui/panel';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import { when } from '@/lib/kernel-format';
import { IDLE } from '../../settings/action-state';
import { updatePersonalAction } from '../actions';
import { toast } from '@/components/ui/toast';

export function PersonalTab({ employee, canEdit }: { employee: EmployeeDto; canEdit: boolean }) {
  const address = (value: EmployeeDto['currentAddress']) =>
    value
      ? [
          value.line1,
          value.line2,
          value.municipality,
          value.district,
          value.province,
          value.country,
        ]
          .filter(Boolean)
          .join(', ')
      : null;
  const emergency = employee.emergencyContact
    ? [
        employee.emergencyContact.name,
        employee.emergencyContact.relationship,
        employee.emergencyContact.phone,
      ].join(' · ')
    : null;
  const facts = [
    {
      key: 'gender',
      label: 'Gender',
      value: employee.gender ? EMPLOYEE_GENDER_LABELS[employee.gender] : '—',
    },
    {
      key: 'birth',
      label: 'Date of birth',
      value: employee.dateOfBirth ? when(employee.dateOfBirth, 'date') : '—',
    },
    { key: 'email', label: 'Personal email', value: employee.personalEmail ?? '—' },
    { key: 'phone', label: 'Personal phone', value: employee.personalPhone ?? '—' },
    { key: 'current', label: 'Current address', value: address(employee.currentAddress) ?? '—' },
    {
      key: 'permanent',
      label: 'Permanent address',
      value: address(employee.permanentAddress) ?? '—',
    },
    { key: 'emergency', label: 'Emergency contact', value: emergency ?? '—' },
  ];
  return (
    <>
      <FactList facts={facts} />
      {canEdit ? <EditPersonal employee={employee} /> : null}
    </>
  );
}

function EditPersonal({ employee }: { employee: EmployeeDto }) {
  const [state, action, pending] = useActionState(updatePersonalAction, IDLE);
  useEffect(() => {
    if (state.status === 'ok') toast.success(state.message);
  }, [state]);
  return (
    <Dialog
      title="Edit personal details"
      trigger={<Button variant="secondary">Edit personal details</Button>}
      size="large"
    >
      <form noValidate action={action}>
        <input type="hidden" name="employeeId" value={employee.id} />
        <input type="hidden" name="expectedVersion" value={employee.version ?? 1} />
        <Field label="Gender">
          {(control) => (
            <Select name="gender" defaultValue={employee.gender ?? ''} {...control}>
              <option value="">Choose</option>
              {Object.entries(EMPLOYEE_GENDER_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Date of birth">
          {(control) => (
            <DatePicker
              name="dateOfBirth"
              defaultValue={employee.dateOfBirth ?? ''}
              validation="aria"
              {...control}
            />
          )}
        </Field>
        <Field label="Personal email">
          {(control) => (
            <Input
              name="personalEmail"
              type="email"
              defaultValue={employee.personalEmail ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Personal phone">
          {(control) => (
            <Input name="personalPhone" defaultValue={employee.personalPhone ?? ''} {...control} />
          )}
        </Field>
        <Field label="Current address line 1">
          {(control) => (
            <Input
              name="currentAddress.line1"
              defaultValue={employee.currentAddress?.line1 ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Current address line 2" optional>
          {(control) => (
            <Input
              name="currentAddress.line2"
              defaultValue={employee.currentAddress?.line2 ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Current municipality" optional>
          {(control) => (
            <Input
              name="currentAddress.municipality"
              defaultValue={employee.currentAddress?.municipality ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Current district" optional>
          {(control) => (
            <Input
              name="currentAddress.district"
              defaultValue={employee.currentAddress?.district ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Current province" optional>
          {(control) => (
            <Input
              name="currentAddress.province"
              defaultValue={employee.currentAddress?.province ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Current country">
          {(control) => (
            <Input
              name="currentAddress.country"
              defaultValue={employee.currentAddress?.country ?? 'NP'}
              {...control}
            />
          )}
        </Field>
        <Field label="Permanent address line 1">
          {(control) => (
            <Input
              name="permanentAddress.line1"
              defaultValue={employee.permanentAddress?.line1 ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Permanent address line 2" optional>
          {(control) => (
            <Input
              name="permanentAddress.line2"
              defaultValue={employee.permanentAddress?.line2 ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Permanent municipality" optional>
          {(control) => (
            <Input
              name="permanentAddress.municipality"
              defaultValue={employee.permanentAddress?.municipality ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Permanent district" optional>
          {(control) => (
            <Input
              name="permanentAddress.district"
              defaultValue={employee.permanentAddress?.district ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Permanent province" optional>
          {(control) => (
            <Input
              name="permanentAddress.province"
              defaultValue={employee.permanentAddress?.province ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Permanent country">
          {(control) => (
            <Input
              name="permanentAddress.country"
              defaultValue={employee.permanentAddress?.country ?? 'NP'}
              {...control}
            />
          )}
        </Field>
        <Field label="Emergency contact name" optional>
          {(control) => (
            <Input
              name="emergencyContact.name"
              defaultValue={employee.emergencyContact?.name ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Emergency contact relationship" optional>
          {(control) => (
            <Input
              name="emergencyContact.relationship"
              defaultValue={employee.emergencyContact?.relationship ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Emergency contact phone" optional>
          {(control) => (
            <Input
              name="emergencyContact.phone"
              defaultValue={employee.emergencyContact?.phone ?? ''}
              {...control}
            />
          )}
        </Field>
        {state.status === 'error' ? <p role="alert">{state.message}</p> : null}
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Save'}
        </Button>
      </form>
    </Dialog>
  );
}
