'use client';

import {
  PortalCompanyUserSchema,
  type PortalCompanyUser,
  type PortalDisplay,
} from '@bos/contracts';
import { useState } from 'react';

import pageStyles from '@/components/portal/page.module.css';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Tooltip } from '@/components/ui/tooltip';
import { displayFormat } from '@/lib/display';

import { PortalToastRegion, usePortalToasts } from '../../projects/_components/portal-toast';
import { UserDialog, type Action } from './user-dialog';
import styles from './users-admin.module.css';

const statuses = {
  active: ['Active', 'success'],
  invited: ['Invited', 'info'],
  disabled: ['Disabled', 'neutral'],
} as const;
const lastAdminReason = 'Your company must keep at least one active administrator.';
const notInvitedReason = 'Only invitations that haven’t been accepted can be cancelled.';

function RowAction({
  label,
  reason,
  onClick,
}: {
  label: string;
  reason: string;
  onClick: () => void;
}) {
  const button = (
    <Button size="small" variant="secondary" disabled={!!reason} onClick={onClick}>
      {label}
    </Button>
  );
  return reason ? (
    <Tooltip content={reason}>
      <span tabIndex={0}>{button}</span>
    </Tooltip>
  ) : (
    button
  );
}

export function UsersAdmin({
  initialUsers,
  currentUserId,
  display,
}: {
  initialUsers: PortalCompanyUser[];
  currentUserId: string | null;
  display: PortalDisplay;
}) {
  const [users, setUsers] = useState(initialUsers);
  const [action, setAction] = useState<Action | null>(null);
  const { toasts, addToast, dismissToast } = usePortalToasts();
  const activeAdminCount = users.filter(
    (u) => u.role === 'customer_admin' && u.status === 'active',
  ).length;
  const { day } = displayFormat(display);
  // Reload the list after the server says a row changed under us. A failed reload keeps the old list.
  async function reload() {
    try {
      const response = await fetch('/api/users', { cache: 'no-store' });
      if (!response.ok) return;
      const parsed = PortalCompanyUserSchema.array().safeParse(await response.json());
      if (parsed.success) setUsers(parsed.data);
    } catch {
      // The error toast already shown is enough.
    }
  }
  return (
    <main className={pageStyles.main}>
      <header className={styles.header}>
        <div>
          <h1 className={pageStyles.title}>Company users</h1>
          <p className={pageStyles.lede}>
            Invite colleagues to your customer portal, update roles, and manage access.
          </p>
        </div>
        <Button onClick={() => setAction({ kind: 'invite' })}>Invite user</Button>
      </header>
      {users.length ? (
        <Card className={styles.tableCard}>
          <table className={styles.table} aria-label="Company users">
            <thead>
              <tr>
                {['Name', 'Email', 'Role', 'Status', 'Invited', 'Last sign-in', 'Actions'].map(
                  (label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {users.map((user) => {
                const self = currentUserId !== null && user.id === currentUserId;
                const last =
                  user.role === 'customer_admin' &&
                  user.status === 'active' &&
                  activeAdminCount <= 1;
                const roleReason = self
                  ? 'You cannot change your own role.'
                  : last
                    ? lastAdminReason
                    : '';
                const statusReason = self
                  ? 'You cannot deactivate your own account.'
                  : last
                    ? lastAdminReason
                    : user.status === 'invited'
                      ? 'Invited accounts must complete sign-in before their status can change.'
                      : '';
                const [label, tone] = statuses[user.status];
                return (
                  <tr key={user.id}>
                    <th scope="row">
                      {user.displayName} {self && <Badge>You</Badge>}
                    </th>
                    <td>{user.email}</td>
                    <td>{user.role === 'customer_admin' ? 'Customer admin' : 'Customer user'}</td>
                    <td>
                      <Badge tone={tone}>{label}</Badge>
                    </td>
                    <td>{user.invitedAt ? day(user.invitedAt.slice(0, 10)) : '—'}</td>
                    <td>{user.lastLoginAt ? day(user.lastLoginAt.slice(0, 10)) : '—'}</td>
                    <td>
                      <div className={styles.actions}>
                        <RowAction
                          label="Change role"
                          reason={roleReason}
                          onClick={() => setAction({ kind: 'role', user })}
                        />
                        <RowAction
                          label={user.status === 'disabled' ? 'Reactivate' : 'Deactivate'}
                          reason={statusReason}
                          onClick={() => setAction({ kind: 'status', user })}
                        />
                        <RowAction
                          label="Cancel invitation"
                          reason={user.status === 'invited' ? '' : notInvitedReason}
                          onClick={() => setAction({ kind: 'cancel', user })}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      ) : (
        <EmptyState title="No company users yet">
          Invite a colleague to give them access.
        </EmptyState>
      )}
      {action && (
        <UserDialog
          action={action}
          onClose={() => setAction(null)}
          onSaved={(updated, message) => {
            setUsers((current) =>
              current.some((u) => u.id === updated.id)
                ? current.map((u) => (u.id === updated.id ? updated : u))
                : [...current, updated],
            );
            setAction(null);
            addToast('success', message);
          }}
          onCancelled={(result) => {
            if (!result.ok) {
              addToast('error', result.message);
              if (result.stale) {
                setAction(null);
                void reload();
              }
              return;
            }
            setUsers((current) => current.filter((u) => u.id !== result.userId));
            setAction(null);
            addToast('success', 'Invitation cancelled');
          }}
        />
      )}
      <PortalToastRegion toasts={toasts} onDismiss={dismissToast} />
    </main>
  );
}
