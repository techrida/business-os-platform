'use client';

import type { PartyRole } from '@bos/contracts';
import { useActionState } from 'react';

import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';

import { attachRoleAction } from './actions';
import type { RoleFormState } from './form-state';
import { ROLE_LABEL } from './model';
import styles from './parties.module.css';

/** Attach one of the roles the organization does not hold yet (R-3). */
export function AttachRoleForm({
  partyId,
  roles,
}: {
  partyId: string;
  roles: readonly PartyRole[];
}) {
  const [state, formAction, pending] = useActionState<RoleFormState, FormData>(
    attachRoleAction,
    {},
  );
  if (roles.length === 0) return null;
  return (
    <form action={formAction} noValidate className={styles.contactActions}>
      <input type="hidden" name="partyId" value={partyId} />
      <Select
        name="role"
        aria-label="Role to attach"
        defaultValue={roles[0]}
        options={roles.map((role) => ({ value: role, label: ROLE_LABEL[role] }))}
      />
      <Button type="submit" variant="secondary" size="small" disabled={pending}>
        {pending ? 'Attaching' : 'Attach role'}
      </Button>
      {state.error ? (
        <p role="alert" className={styles.errorText}>
          {state.error}
        </p>
      ) : null}
      {state.saved ? (
        <p role="status" className={styles.noticeText}>
          {state.saved}
        </p>
      ) : null}
    </form>
  );
}
