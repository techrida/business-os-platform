'use client';

import { useActionState } from 'react';
import type { EmploymentType } from '@bos/contracts';
import { EMPLOYMENT_TYPES } from '@bos/contracts';
import { EMPLOYMENT_TYPE_LABELS } from '@/components/people/labels/people';
import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';
import { Button, LinkButton } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import { PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import type { EmployeeFormState } from '../_lib/state';
import styles from './people.module.css';

type Props = {
  mode: 'create' | 'edit';
  action: (s: EmployeeFormState, f: FormData) => Promise<EmployeeFormState>;
  idempotencyKey: string;
  initial: Partial<Record<string, string>>;
  employeeId?: string;
  version?: number;
  logins: readonly MemberOption[];
  cancelHref: string;
};

export function EmployeeForm({
  mode,
  action,
  idempotencyKey,
  initial,
  employeeId,
  version,
  logins,
  cancelHref,
}: Props) {
  const [state, formAction, pending] = useActionState(action, { key: idempotencyKey, errors: {} });
  const values = initial;
  return (
    <form noValidate action={formAction} className={styles.form}>
      <PageHeader
        title={mode === 'create' ? 'Add employee' : 'Edit employee'}
        actions={
          <>
            <LinkButton href={cancelHref} variant="secondary">
              Cancel
            </LinkButton>
            <Button type="submit" disabled={pending}>
              {pending ? 'Saving' : 'Save'}
            </Button>
          </>
        }
      />
      {state.error ? <p role="alert">{state.error}</p> : null}
      <Panel title="Employment">
        <input type="hidden" name="idempotencyKey" value={state.key} />
        {mode === 'edit' ? (
          <>
            <input type="hidden" name="employeeId" value={employeeId} />
            <input type="hidden" name="expectedVersion" value={version} />
          </>
        ) : null}
        <div className={styles.formGrid}>
          <Field label="Employee number" error={state.errors.employeeNo}>
            {(control) => (
              <Input
                name="employeeNo"
                required
                defaultValue={values.employeeNo ?? ''}
                {...control}
              />
            )}
          </Field>
          <Field label="Legal name" error={state.errors.legalName}>
            {(control) => (
              <Input name="legalName" required defaultValue={values.legalName ?? ''} {...control} />
            )}
          </Field>
          <Field label="Preferred name" optional error={state.errors.preferredName}>
            {(control) => (
              <Input name="preferredName" defaultValue={values.preferredName ?? ''} {...control} />
            )}
          </Field>
          <Field label="Work email" optional error={state.errors.workEmail}>
            {(control) => (
              <Input
                name="workEmail"
                type="email"
                defaultValue={values.workEmail ?? ''}
                {...control}
              />
            )}
          </Field>
          <Field label="Work phone" optional error={state.errors.workPhone}>
            {(control) => (
              <Input name="workPhone" defaultValue={values.workPhone ?? ''} {...control} />
            )}
          </Field>
          <Field label="Employment type" error={state.errors.employmentType}>
            {(control) => (
              <Select
                name="employmentType"
                defaultValue={values.employmentType ?? 'permanent'}
                {...control}
              >
                {EMPLOYMENT_TYPES.map((type: EmploymentType) => (
                  <option key={type} value={type}>
                    {EMPLOYMENT_TYPE_LABELS[type]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Join date" optional error={state.errors.joinDate}>
            {(control) => (
              <DatePicker
                name="joinDate"
                defaultValue={values.joinDate ?? ''}
                validation="aria"
                {...control}
              />
            )}
          </Field>
          <Field label="Probation ends" optional error={state.errors.probationEndDate}>
            {(control) => (
              <DatePicker
                name="probationEndDate"
                defaultValue={values.probationEndDate ?? ''}
                validation="aria"
                {...control}
              />
            )}
          </Field>
          {mode === 'create' ? (
            <Field label="Login" optional>
              {(control) => (
                <MemberPicker
                  name="userId"
                  people={logins}
                  label="Login"
                  defaultValue={initial.userId ?? ''}
                  describedBy={control['aria-describedby']}
                />
              )}
            </Field>
          ) : null}
        </div>
      </Panel>
    </form>
  );
}
