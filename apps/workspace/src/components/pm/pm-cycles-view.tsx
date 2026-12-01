'use client';

import { useId, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { todayInKathmandu } from '@/components/settings/number-format';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, LinkButton } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/field';
import { PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { TabNav } from '@/components/ui/tab-nav';
import { Tooltip } from '@/components/ui/tooltip';
import {
  archivePmCycle,
  createPmCycle,
  deletePmCycle,
  PmClientError,
  updatePmCycle,
} from './pm-client';
import type { PmBoardInitialData, PmCycleDto } from './pm-types';
import { readonlyProjectReason, stateGroupLabel } from './pm-view-model';
import styles from './pm-cycles-view.module.css';

type Props = Pick<
  PmBoardInitialData,
  'project' | 'cycles' | 'states' | 'workItems' | 'capabilities'
> & { occupiedCycleIds?: string[] };
type ConfirmAction = { kind: 'archive' | 'delete'; cycle: PmCycleDto };
type CycleAction = { kind: 'create' } | { kind: 'edit'; cycle: PmCycleDto } | ConfirmAction;

const groups = ['backlog', 'unstarted', 'started', 'completed'] as const;

function cycleStatus(cycle: PmCycleDto, today: string) {
  if (cycle.endDate && cycle.endDate < today) return 'Ended';
  if (cycle.startDate && cycle.startDate > today) return 'Upcoming';
  return cycle.startDate || cycle.endDate ? 'Active' : 'Unscheduled';
}

function showError(error: unknown) {
  if (error instanceof PmClientError && error.reload) {
    toast.error(error.message, {
      action: { label: 'Reload', onClick: () => window.location.reload() },
    });
  } else {
    toast.error(error instanceof Error ? error.message : 'Could not save the cycle change.');
  }
}

function CycleButton({
  label,
  reason,
  onClick,
  primary,
}: {
  label: string;
  reason: string | null;
  onClick: () => void;
  primary?: boolean;
}) {
  const button = (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      size={primary ? 'medium' : 'small'}
      disabled={Boolean(reason)}
      onClick={onClick}
    >
      {label}
    </Button>
  );
  return reason ? (
    <Tooltip content={reason}>
      <span className={styles.mutedAction} tabIndex={0} aria-label={label}>
        {button}
      </span>
    </Tooltip>
  ) : (
    button
  );
}

function CycleEditor({
  projectId,
  cycle,
  close,
  onSaved,
}: {
  projectId: string;
  cycle?: PmCycleDto | undefined;
  close: () => void;
  onSaved: (saved: PmCycleDto) => void;
}) {
  const formId = useId();
  const [name, setName] = useState(cycle?.name ?? '');
  const [startDate, setStartDate] = useState(cycle?.startDate ?? '');
  const [endDate, setEndDate] = useState(cycle?.endDate ?? '');
  const [saving, setSaving] = useState(false);
  const dateError =
    startDate && endDate && startDate > endDate
      ? 'End date must be on or after the start date.'
      : undefined;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !name.trim() || dateError) return;
    setSaving(true);
    const fields = { name: name.trim(), startDate: startDate || null, endDate: endDate || null };
    try {
      const saved = cycle
        ? await updatePmCycle(projectId, cycle.id, { ...fields, expectedVersion: cycle.version })
        : await createPmCycle(projectId, fields);
      onSaved(saved);
      toast.success(cycle ? 'Cycle updated.' : 'Cycle created.');
      close();
    } catch (error) {
      showError(error);
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      locked={saving}
      title={cycle ? 'Edit cycle' : 'New cycle'}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={saving || !name.trim() || Boolean(dateError)}
          >
            {cycle ? 'Save changes' : 'Create cycle'}
          </Button>
        </>
      }
    >
      <form
        noValidate
        id={formId}
        className={styles.form}
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <Field label="Name">
          {(field) => (
            <Input
              {...field}
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={200}
            />
          )}
        </Field>
        <Field label="Start date" optional>
          {(field) => (
            <DatePicker {...field} name="startDate" value={startDate} onChange={setStartDate} />
          )}
        </Field>
        <Field label="End date" optional error={dateError}>
          {(field) => (
            <DatePicker {...field} name="endDate" value={endDate} onChange={setEndDate} />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

export function PmCyclesView({
  project,
  cycles,
  states,
  workItems,
  capabilities,
  occupiedCycleIds = [],
}: Props) {
  const [rows, setRows] = useState(cycles);
  const [action, setAction] = useState<CycleAction | null>(null);
  const today = todayInKathmandu();
  const base = `/projects/${project.id}`;
  const readOnly = capabilities.projectEditable
    ? null
    : (readonlyProjectReason(project.status) ?? 'This project is read-only.');
  const reason =
    readOnly ?? (capabilities.canWriteCycles ? null : 'Cycle write permission is required.');
  const stateGroups = new Map(states.map((state) => [state.id, state.group]));
  const occupied = new Set(occupiedCycleIds);
  const cycleStats = new Map<
    string,
    { backlog: number; unstarted: number; started: number; completed: number }
  >();
  for (const item of workItems) {
    if (!item.cycleId) continue;
    const stats = cycleStats.get(item.cycleId) ?? {
      backlog: 0,
      unstarted: 0,
      started: 0,
      completed: 0,
    };
    occupied.add(item.cycleId);
    const group = stateGroups.get(item.stateId);
    if (group && group !== 'cancelled') stats[group] += 1;
    cycleStats.set(item.cycleId, stats);
  }

  async function confirm({ cycle, kind }: ConfirmAction) {
    if (reason || (kind === 'delete' && occupied.has(cycle.id))) return false;
    try {
      if (kind === 'archive') {
        await archivePmCycle(project.id, cycle.id, { expectedVersion: cycle.version });
      } else {
        await deletePmCycle(project.id, cycle.id);
      }
      setRows((current) => current.filter((row) => row.id !== cycle.id));
      toast.success(kind === 'archive' ? 'Cycle archived.' : 'Cycle deleted.');
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  return (
    <div className={styles.view}>
      <PageHeader
        title={`${project.code} · ${project.name}`}
        status={
          <Badge>
            {project.status === 'uat'
              ? 'UAT'
              : project.status.charAt(0).toUpperCase() +
                project.status.slice(1).replaceAll('_', ' ')}
          </Badge>
        }
        actions={
          <CycleButton
            primary
            label="+ New cycle"
            reason={reason}
            onClick={() => setAction({ kind: 'create' })}
          />
        }
      />
      <TabNav
        label="Project navigation"
        activeHref={`${base}/cycles`}
        items={[
          { label: 'Board', href: `${base}/board` },
          { label: 'Milestones', href: `${base}/milestones` },
          { label: 'Cycles', href: `${base}/cycles` },
        ]}
      />
      {readOnly && (
        <Alert tone="info" role="status">
          {readOnly}
        </Alert>
      )}
      {rows.length === 0 && <EmptyState title="No cycles yet" />}
      {rows.map((cycle) => {
        const stats = cycleStats.get(cycle.id);
        const active = groups.reduce((total, group) => total + (stats?.[group] ?? 0), 0);
        const completed = stats?.completed ?? 0;
        const status = cycleStatus(cycle, today);
        const deleteReason = occupied.has(cycle.id)
          ? 'Archive cycles that still contain work items'
          : reason;
        return (
          <Panel
            key={cycle.id}
            title={cycle.name}
            actions={
              <Badge
                tone={status === 'Active' ? 'success' : status === 'Upcoming' ? 'info' : 'neutral'}
              >
                {status}
              </Badge>
            }
          >
            <div className={styles.card}>
              {(cycle.startDate || cycle.endDate) && (
                <div className={styles.dates}>
                  {cycle.startDate && (
                    <span>
                      Starts <time dateTime={cycle.startDate}>{cycle.startDate}</time>
                    </span>
                  )}
                  {cycle.endDate && (
                    <span>
                      Ends <time dateTime={cycle.endDate}>{cycle.endDate}</time>
                    </span>
                  )}
                </div>
              )}
              <div className={styles.progress}>
                <strong>
                  {completed} of {active} completed
                </strong>
                <progress
                  aria-label={`${cycle.name} completion`}
                  value={completed}
                  max={Math.max(active, 1)}
                />
              </div>
              <dl className={styles.stats}>
                {groups.map((group) => (
                  <div key={group}>
                    <dt>{stateGroupLabel(group)}</dt>
                    <dd>{stats?.[group] ?? 0}</dd>
                  </div>
                ))}
              </dl>
              <div className={styles.footer}>
                <LinkButton
                  variant="tertiary"
                  size="small"
                  href={`${base}/board?cycle=${cycle.id}`}
                >
                  View on board
                </LinkButton>
                <div className={styles.actions}>
                  <CycleButton
                    label="Edit"
                    reason={reason}
                    onClick={() => setAction({ kind: 'edit', cycle })}
                  />
                  <CycleButton
                    label="Archive"
                    reason={reason}
                    onClick={() => setAction({ kind: 'archive', cycle })}
                  />
                  <CycleButton
                    label="Delete"
                    reason={deleteReason}
                    onClick={() => setAction({ kind: 'delete', cycle })}
                  />
                </div>
              </div>
            </div>
          </Panel>
        );
      })}
      {!reason && (action?.kind === 'create' || action?.kind === 'edit') && (
        <CycleEditor
          projectId={project.id}
          cycle={action.kind === 'edit' ? action.cycle : undefined}
          close={() => setAction(null)}
          onSaved={(saved) =>
            setRows((current) =>
              action.kind === 'create'
                ? [...current, saved]
                : current.map((row) => (row.id === saved.id ? saved : row)),
            )
          }
        />
      )}
      {!reason && action && (action.kind === 'archive' || action.kind === 'delete') && (
        <ConfirmDialog
          open
          title={action.kind === 'archive' ? 'Archive cycle?' : 'Delete cycle?'}
          description={
            action.kind === 'archive'
              ? `Archive ${action.cycle.name} and keep its work item history.`
              : `Permanently delete ${action.cycle.name}.`
          }
          confirmLabel={action.kind === 'archive' ? 'Archive cycle' : 'Delete cycle'}
          destructive={action.kind === 'delete'}
          onOpenChange={(open) => {
            if (!open) setAction(null);
          }}
          onConfirm={() => confirm(action)}
        />
      )}
    </div>
  );
}
