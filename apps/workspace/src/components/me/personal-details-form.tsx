'use client';

import type { CountryCode, EmployeeAddress } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { savePersonalDetailsAction } from '@/app/(app)/me/profile/actions';
import { IDLE } from '@/app/(app)/settings/action-state';
import { FormStatus } from '@/app/(app)/settings/form-status';
import { EMPLOYEE_GENDER_LABELS } from '@/components/people/labels/people';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { CountrySelect } from '@/components/ui/country-select';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';

import type { PersonalDetailsValues } from './personal-details-input';

const FORM_ID = 'personal-details-form';
const ADDRESS_PARTS = [
  ['Line1', 'Address line 1', 'line1'],
  ['Line2', 'Address line 2', 'line2'],
  ['Municipality', 'Municipality', 'municipality'],
  ['District', 'District', 'district'],
  ['Province', 'Province', 'province'],
] as const;

/** "Edit personal details" on My record: the person's own personal fields and emergency contact, in a dialog. */
export function PersonalDetailsForm({
  employeeId,
  version,
  initial,
}: {
  employeeId: string;
  version: number;
  initial: Partial<PersonalDetailsValues>;
}): React.JSX.Element {
  const [state, action, pending] = useActionState(savePersonalDetailsAction, IDLE);
  const [open, setOpen] = useState(false);
  // Close on a successful save, once per answer, while rendering (never in an effect).
  const [handled, setHandled] = useState(state);
  if (handled !== state) {
    setHandled(state);
    if (state.status === 'ok') setOpen(false);
  }
  const errors = state.fieldErrors ?? {};
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const showsSummary = state.status === 'error' && Object.keys(errors).length === 0;

  const text = (name: string, fallback: string | null | undefined): string =>
    kept[name] ?? fallback ?? '';
  const contact = initial.emergencyContact;

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        locked={pending}
        closeOnOutsideClick={false}
        trigger={<Button variant="secondary">Edit personal details</Button>}
        title="Edit personal details"
        footer={
          <>
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button type="submit" form={FORM_ID} disabled={pending}>
              Save
            </Button>
          </>
        }
      >
        <form id={FORM_ID} noValidate aria-label="Edit personal details" action={action}>
          <input type="hidden" name="employeeId" value={employeeId} />
          <input type="hidden" name="expectedVersion" value={version} />
          {showsSummary ? (
            <Alert tone="error" role="alert">
              {state.message}
            </Alert>
          ) : null}
          <Field optional label="Gender" error={errors.gender}>
            {(control) => (
              <Select {...control} name="gender" defaultValue={text('gender', initial.gender)}>
                <option value="">Not set</option>
                {Object.entries(EMPLOYEE_GENDER_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field optional label="Date of birth" error={errors.dateOfBirth}>
            {(control) => {
              const value = text('dateOfBirth', initial.dateOfBirth);
              return (
                <DatePicker
                  {...control}
                  name="dateOfBirth"
                  validation="aria"
                  {...(value ? { defaultValue: value } : {})}
                />
              );
            }}
          </Field>
          <Field optional label="Personal email" error={errors.personalEmail}>
            {(control) => (
              <Input
                {...control}
                name="personalEmail"
                type="email"
                autoComplete="email"
                defaultValue={text('personalEmail', initial.personalEmail)}
              />
            )}
          </Field>
          <Field optional label="Personal phone" error={errors.personalPhone}>
            {(control) => (
              <Input
                {...control}
                name="personalPhone"
                type="tel"
                autoComplete="tel"
                defaultValue={text('personalPhone', initial.personalPhone)}
              />
            )}
          </Field>
          <AddressGroup
            legend="Current address"
            prefix="current"
            address={initial.currentAddress}
            kept={kept}
            errors={errors}
          />
          <AddressGroup
            legend="Permanent address"
            prefix="permanent"
            address={initial.permanentAddress}
            kept={kept}
            errors={errors}
          />
          <fieldset>
            <legend>Emergency contact</legend>
            <Field optional label="Name" error={errors.emergencyName}>
              {(control) => (
                <Input
                  {...control}
                  name="emergencyName"
                  defaultValue={text('emergencyName', contact?.name)}
                />
              )}
            </Field>
            <Field optional label="Relationship" error={errors.emergencyRelationship}>
              {(control) => (
                <Input
                  {...control}
                  name="emergencyRelationship"
                  defaultValue={text('emergencyRelationship', contact?.relationship)}
                />
              )}
            </Field>
            <Field optional label="Phone" error={errors.emergencyPhone}>
              {(control) => (
                <Input
                  {...control}
                  name="emergencyPhone"
                  type="tel"
                  defaultValue={text('emergencyPhone', contact?.phone)}
                />
              )}
            </Field>
          </fieldset>
        </form>
      </Dialog>
      {/* Outside the dialog, so the success toast still fires after the dialog closes. */}
      <FormStatus state={state} pending={pending} inline={false} />
    </>
  );
}

function AddressGroup({
  legend,
  prefix,
  address,
  kept,
  errors,
}: {
  legend: string;
  prefix: 'current' | 'permanent';
  address: EmployeeAddress | null | undefined;
  kept: Record<string, string>;
  errors: Record<string, string>;
}): React.JSX.Element {
  // The API sends ISO codes; Nepal when there is no address yet.
  const [country, setCountry] = useState<CountryCode>(
    (kept[`${prefix}Country`] || address?.country || 'NP') as CountryCode,
  );
  return (
    <fieldset>
      <legend>{legend}</legend>
      {ADDRESS_PARTS.map(([part, label, key]) => (
        <Field key={part} optional label={label} error={errors[`${prefix}${part}`]}>
          {(control) => (
            <Input
              {...control}
              name={`${prefix}${part}`}
              defaultValue={kept[`${prefix}${part}`] ?? address?.[key] ?? ''}
            />
          )}
        </Field>
      ))}
      <Field label="Country">
        {(control) => (
          <CountrySelect
            {...control}
            name={`${prefix}Country`}
            value={country}
            onChange={setCountry}
          />
        )}
      </Field>
    </fieldset>
  );
}
