'use client';

import { FloatingActionBar } from '@/components/ui/floating-action-bar';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  PROJECT_STATUS_TRANSITIONS,
  P5ReasonSchema,
  type ProjectDto,
  type ProjectStatus,
} from '@bos/contracts';
import { Button, LinkButton } from '@/components/ui/button';
import { Dialog, ConfirmDialog } from '@/components/ui/dialog';
import { HeaderAction } from '@/components/ui/header-action';
import { Field, Textarea } from '@/components/ui/field';
import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';
import { Alert } from '@/components/ui/alert';
import { toast } from '@/components/ui/toast';
import { projectCommand } from '../../_lib/model';
import styles from '../../_components/projects.module.css';

export const BASELINE_REQUIRED =
  'Baseline budget must be approved by Management before activating this project.';
type Action = { label: string; path: string; reason?: boolean; reassign?: boolean };
export type LifecyclePermissions = {
  write: boolean;
  activate: boolean;
  hold: boolean;
  reassign: boolean;
  close: boolean;
};
export function Lifecycle({
  project,
  permissions,
  people,
  isAssignedPm,
}: {
  project: ProjectDto;
  permissions: LifecyclePermissions;
  people: MemberOption[];
  isAssignedPm: boolean;
}) {
  const router = useRouter();
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [manager, setManager] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ reason?: string; manager?: string }>({});
  const formRef = useRef<HTMLFormElement>(null);
  // Bumped on every refused submit: focus moves to the first field in error, so its label and error are read.
  const [refusals, setRefusals] = useState(0);
  useEffect(() => {
    if (refusals > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refusals]);
  // An optional key is cleared by deleting it: `{ key: undefined }` is not assignable under exactOptionalPropertyTypes.
  const clearFieldError = (field: 'reason' | 'manager') =>
    setFieldErrors((all) => {
      const next = { ...all };
      delete next[field];
      return next;
    });
  const key = useRef('');
  const targets = PROJECT_STATUS_TRANSITIONS[project.status];
  const allowed = (target: ProjectStatus, permit: boolean) => permit && targets.includes(target);
  const actions: Action[] = [];
  if (allowed('planned', permissions.write))
    actions.push({ label: 'Mark as Planned', path: 'plan' });
  if (allowed('active', permissions.activate && isAssignedPm) && project.status === 'planned')
    actions.push({ label: 'Activate Project', path: 'activate' });
  if (allowed('on_hold', permissions.hold))
    actions.push({ label: 'Put on Hold', path: 'hold', reason: true });
  if (allowed('active', permissions.hold) && project.status === 'on_hold')
    actions.push({ label: 'Resume Project', path: 'resume' });
  if (allowed('awaiting_customer', permissions.hold))
    actions.push({ label: 'Await Customer', path: 'await-customer', reason: true });
  if (allowed('uat', permissions.write)) actions.push({ label: 'Move to UAT', path: 'uat' });
  if (allowed('active', permissions.hold) && project.status === 'awaiting_customer')
    actions.push({ label: 'Resume from Customer', path: 'resume-from-customer' });
  if (allowed('active', permissions.write) && project.status === 'uat')
    actions.push({ label: 'Revert to Active', path: 'uat/revert', reason: true });
  if (allowed('cancelled', permissions.hold))
    actions.push({ label: 'Request Cancellation', path: 'cancellation-request', reason: true });
  if (permissions.reassign && targets.length)
    actions.push({ label: 'Reassign PM', path: 'project-manager', reason: true, reassign: true });
  const begin = (next: Action) => {
    setAction(next);
    setReason('');
    setManager('');
    setError('');
    setFieldErrors({});
    key.current = crypto.randomUUID();
  };
  async function submit(current: Action) {
    const next: { reason?: string; manager?: string } = {};
    if (current.reason && !P5ReasonSchema.safeParse(reason).success)
      next.reason = 'Enter a reason.';
    if (current.reassign && !manager) next.manager = 'Choose a project manager.';
    if (next.reason !== undefined || next.manager !== undefined) {
      setFieldErrors(next);
      setRefusals((n) => n + 1);
      return false;
    }
    setFieldErrors({});
    setError('');
    setBusy(true);
    try {
      await projectCommand(
        `/api/projects/${project.id}/${current.path}`,
        'POST',
        {
          expectedVersion: project.version,
          ...(current.reason ? { reason: reason.trim() } : {}),
          ...(current.reassign ? { projectManagerUserId: manager } : {}),
        },
        current.path === 'cancellation-request' ? key.current : undefined,
      );
      toast.success(
        current.path === 'cancellation-request'
          ? 'Cancellation requested for approval'
          : 'Project updated',
      );
      setAction(null);
      router.refresh();
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not update project.';
      setError(message);
      toast.error(message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.stack}>
      <FloatingActionBar className={styles.actions}>
        {actions.map((item) =>
          item.path === 'activate' ? (
            <HeaderAction
              key={item.path}
              missing={project.baselineBudgetApprovedAt === null ? [BASELINE_REQUIRED] : []}
              disabled={busy}
              onClick={() => begin(item)}
            >
              {item.label}
            </HeaderAction>
          ) : (
            <Button key={item.path} variant="secondary" disabled={busy} onClick={() => begin(item)}>
              {item.label}
            </Button>
          ),
        )}
        {allowed('completed', permissions.close) && (
          <LinkButton href={`/projects/${project.id}/closure`}>Complete Project</LinkButton>
        )}
      </FloatingActionBar>
      {action &&
        (action.reason ? (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setAction(null);
            }}
            locked={busy}
            title={action.label}
            description={
              action.path === 'cancellation-request'
                ? 'The project will be cancelled only after approval.'
                : 'The reason will be recorded.'
            }
            footer={
              <>
                <Button variant="secondary" disabled={busy} onClick={() => setAction(null)}>
                  Cancel
                </Button>
                <Button type="submit" form="project-lifecycle" disabled={busy}>
                  {action.label}
                </Button>
              </>
            }
          >
            <form
              className={styles.stack}
              id="project-lifecycle"
              ref={formRef}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void submit(action);
              }}
            >
              {error && (
                <Alert tone="error" role="alert">
                  {error}
                </Alert>
              )}
              {action.reassign && (
                <Field label="Project Manager" error={fieldErrors.manager}>
                  {(p) => (
                    <MemberPicker
                      id={p.id}
                      labelledBy={p['aria-labelledby']}
                      describedBy={p['aria-describedby']}
                      invalid={p['aria-invalid'] === true}
                      people={people.filter((person) => person.id !== project.projectManagerUserId)}
                      value={manager}
                      onChange={(next) => {
                        setManager(next);
                        clearFieldError('manager');
                      }}
                      required
                    />
                  )}
                </Field>
              )}
              <Field label="Reason" error={fieldErrors.reason}>
                {(p) => (
                  <Textarea
                    {...p}
                    value={reason}
                    onChange={(e) => {
                      setReason(e.target.value);
                      clearFieldError('reason');
                    }}
                    maxLength={2000}
                    required
                  />
                )}
              </Field>
            </form>
          </Dialog>
        ) : (
          <ConfirmDialog
            open
            title={action.label}
            description="Update the project status?"
            confirmLabel={action.label}
            onOpenChange={(open) => {
              if (!open) setAction(null);
            }}
            onConfirm={() => submit(action)}
          />
        ))}
    </div>
  );
}
