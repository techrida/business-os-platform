'use client';

import type { InviteRequestDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Panel } from '@/components/ui/panel';
import { toast } from '@/components/ui/toast';

import {
  approveInviteRequestAction,
  cancelInviteRequestAction,
  rejectInviteRequestAction,
} from './actions';
import { roleLabel } from './role-checkboxes';
import styles from './users.module.css';

export function InviteApprovals({ requests }: { requests: readonly InviteRequestDto[] }) {
  const pending = requests.filter((request) => request.status === 'pending_approval');
  if (pending.length === 0) return null;
  return (
    <Panel
      title="Pending invite approvals"
      description="Invitations that need a Founder or Admin before the email goes out."
    >
      <ul className={styles.pendingList}>
        {pending.map((request) => {
          const name = `${request.givenName} ${request.familyName}`.trim() || request.email;
          const label = `${name} · ${request.email}`;
          return (
            <li key={request.id} className={styles.pendingRow}>
              <div className={styles.pendingInfo}>
                <span className={styles.name}>{name}</span>
                <span className={styles.email}>{request.email}</span>
                {request.roles.length > 0 ? (
                  <ul className={styles.roles}>
                    {request.roles.map((role) => (
                      <li key={role}>
                        <Badge>{roleLabel(role)}</Badge>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className={styles.muted}>No roles</span>
                )}
              </div>
              <div className={styles.pendingActions}>
                {request.canApprove ? (
                  <>
                    <ConfirmDialog
                      trigger={
                        <Button
                          variant="secondary"
                          size="small"
                          aria-label={`Approve invitation for ${label}`}
                        >
                          Approve
                        </Button>
                      }
                      title="Approve invitation?"
                      description={`An invitation will be sent to ${request.email}.`}
                      confirmLabel="Approve and send"
                      onConfirm={async () => {
                        try {
                          const result = await approveInviteRequestAction(request.id);
                          if (result.status === 'ok') {
                            toast.success(result.message);
                            return true;
                          }
                          if (result.status === 'error') toast.error(result.message);
                        } catch {
                          toast.error('Could not approve the invitation request.');
                        }
                        return false;
                      }}
                    />
                    <ConfirmDialog
                      trigger={
                        <Button
                          variant="ghost"
                          size="small"
                          aria-label={`Reject invitation for ${label}`}
                        >
                          Reject
                        </Button>
                      }
                      title="Reject invitation?"
                      description={`No invitation will be sent to ${request.email}.`}
                      confirmLabel="Reject request"
                      destructive
                      onConfirm={async () => {
                        try {
                          const result = await rejectInviteRequestAction(request.id);
                          if (result.status === 'ok') {
                            toast.success(result.message);
                            return true;
                          }
                          if (result.status === 'error') toast.error(result.message);
                        } catch {
                          toast.error('Could not reject the invitation request.');
                        }
                        return false;
                      }}
                    />
                  </>
                ) : null}
                {request.canCancel ? (
                  <ConfirmDialog
                    trigger={
                      <Button
                        variant="ghost"
                        size="small"
                        aria-label={`Cancel invitation request for ${label}`}
                      >
                        Cancel
                      </Button>
                    }
                    title="Cancel invitation request?"
                    description={`The request to invite ${request.email} will be withdrawn.`}
                    confirmLabel="Cancel request"
                    cancelLabel="Keep request"
                    destructive
                    onConfirm={async () => {
                      try {
                        const result = await cancelInviteRequestAction(request.id);
                        if (result.status === 'ok') {
                          toast.success(result.message);
                          return true;
                        }
                        if (result.status === 'error') toast.error(result.message);
                      } catch {
                        toast.error('Could not cancel the invitation request.');
                      }
                      return false;
                    }}
                  />
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
