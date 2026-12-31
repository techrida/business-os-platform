'use client';

import { useActionState, useState } from 'react';
import {
  ACCESS_SCOPE_RANK,
  DEFAULT_ROLE_PERMISSIONS,
  EMPLOYMENT_TYPES,
  type AccessScope,
  type EmploymentType,
  type Permission,
  type RoleKey,
} from '@bos/contracts';
import { EMPLOYMENT_TYPE_LABELS } from '@/components/people/labels/people';
import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';
import { PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { RoleCheckboxes } from '../../settings/users/role-checkboxes';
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
  canInvite?: boolean;
  departments?: readonly { id: string; name: string }[];
  callerGrants?: readonly (readonly [Permission, AccessScope])[];
  callerRoles?: readonly string[];
};

const INVITE_APPROVAL_NOTICE =
  'Includes permissions beyond your role — will be sent to a Founder/Admin for approval before the invitation email goes out.';

const LEVELS = [
  { value: 'staff', label: 'Staff' },
  { value: 'manager', label: 'Manager' },
  { value: 'head', label: 'Head of department' },
] as const;

function inviteNeedsApproval(
  selectedRoles: readonly string[],
  callerGrants: ReadonlyMap<Permission, AccessScope>,
  callerRoles: readonly string[],
): boolean {
  if (!callerGrants.has('admin.roles.write')) return true;
  if (selectedRoles.includes('founder') && !callerRoles.includes('founder')) return true;
  const requested = new Map<Permission, AccessScope>();
  for (const role of selectedRoles) {
    const grants = DEFAULT_ROLE_PERMISSIONS[role as RoleKey];
    if (grants === undefined) continue;
    for (const [permission, scope] of Object.entries(grants)) {
      if (scope === undefined) continue;
      const held = requested.get(permission as Permission);
      if (held === undefined || ACCESS_SCOPE_RANK[held] < ACCESS_SCOPE_RANK[scope as AccessScope]) {
        requested.set(permission as Permission, scope);
      }
    }
  }
  for (const [permission, scope] of requested) {
    const held = callerGrants.get(permission);
    if (held === undefined || ACCESS_SCOPE_RANK[held] < ACCESS_SCOPE_RANK[scope]) {
      return true;
    }
  }
  return false;
}

export function EmployeeForm({
  mode,
  action,
  idempotencyKey,
  initial,
  employeeId,
  version,
  logins,
  cancelHref,
  canInvite = false,
  departments = [],
  callerGrants = [],
  callerRoles = [],
}: Props) {
  const [state, formAction, pending] = useActionState(action, { key: idempotencyKey, errors: {} });
  const [inviteOpen, setInviteOpen] = useState(false);
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
  const values = initial;
  const caller = new Map(callerGrants);
  const needsApproval = inviteOpen && inviteNeedsApproval(selectedRoles, caller, callerRoles);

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
          <Field label="Work email" optional={!inviteOpen} error={state.errors.workEmail}>
            {(control) => (
              <Input
                name="workEmail"
                type="email"
                required={inviteOpen}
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
          {mode === 'create' && canInvite ? (
            <div className={styles.inviteToggle}>
              <label htmlFor="invite-to-business-os" className={styles.checkLabel}>
                <Checkbox
                  id="invite-to-business-os"
                  name="inviteToBusinessOs"
                  checked={inviteOpen}
                  onCheckedChange={(next) => setInviteOpen(next)}
                />
                Invite to Business OS
              </label>
            </div>
          ) : null}
          {mode === 'create' && !inviteOpen ? (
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
          {mode === 'create' && inviteOpen ? (
            <>
              <div className={styles.inviteFull}>
                {needsApproval ? (
                  <Alert tone="info" title="Approval required">
                    {INVITE_APPROVAL_NOTICE}
                  </Alert>
                ) : null}
                <RoleCheckboxes
                  idPrefix="employee-invite-role"
                  legend="Roles"
                  hideLegend
                  checked={selectedRoles}
                  onToggle={(role, on) =>
                    setSelectedRoles((current) =>
                      on
                        ? [...new Set([...current, role])]
                        : current.filter((selected) => selected !== role),
                    )
                  }
                />
              </div>
              <Field label="Department" optional error={state.errors.inviteDepartmentId}>
                {(control) => (
                  <Select
                    name="inviteDepartmentId"
                    defaultValue=""
                    options={[
                      { value: '', label: 'No department' },
                      ...departments.map((department) => ({
                        value: department.id,
                        label: department.name,
                      })),
                    ]}
                    {...control}
                  />
                )}
              </Field>
              <Field label="Access level" optional error={state.errors.inviteLevel}>
                {(control) => (
                  <Select name="inviteLevel" defaultValue="staff" options={LEVELS} {...control} />
                )}
              </Field>
            </>
          ) : null}
        </div>
      </Panel>
    </form>
  );
}
