'use client';

import * as Drawer from '@radix-ui/react-dialog';
import type { UpdatePmWorkItemBody } from '@bos/contracts';
import { PM_PRIORITIES, PM_RELATION_TYPES } from '@bos/contracts/constants';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { toast } from 'sonner';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import { MemberPicker } from '@/components/ui/member-picker';
import { MultiSelect } from '@/components/ui/multi-select';
import { PopoverContainerContext } from '@/components/ui/popover-container';
import { RichText } from '@/components/ui/rich-text';
import { RichTextEditor } from '@/components/ui/rich-text-editor';
import { Select } from '@/components/ui/select';
import { Tooltip } from '@/components/ui/tooltip';
import {
  addWorkItemComment,
  archiveWorkItem,
  assignWorkItem,
  createWorkItem,
  deleteWorkItemComment,
  listWorkItemComments,
  listWorkItemDocuments,
  listWorkItemRelations,
  PmClientError,
  removeWorkItemRelation,
  setWorkItemRelation,
  updateWorkItem,
} from './pm-client';
import { PmDocumentUpload } from './pm-document-upload';
import type {
  PmBoardInitialData,
  PmRelationType,
  PmUploadedFile,
  PmWorkItemComment,
  PmWorkItemDto,
  PmWorkItemRelation,
} from './pm-types';
import {
  canProgressWorkItem,
  canUploadToWorkItem,
  formatWorkItemKey,
  PM_ONLY_ASSIGN_REASON,
  CREATE_PERMISSION_REASON,
  priorityLabel,
  readonlyProjectReason,
} from './pm-view-model';
import styles from './pm-work-item-drawer.module.css';

interface Props {
  data: PmBoardInitialData;
  item: PmWorkItemDto;
  allItems: PmWorkItemDto[];
  onClose: () => void;
  onSelectItem: (item: PmWorkItemDto) => void;
  onItemChange: (item: PmWorkItemDto) => void;
  onArchive: (id: string) => void;
  onConflict: () => void;
}

type ItemDraft = {
  name: string;
  descriptionHtml: string;
  stateId: string;
  priority: PmWorkItemDto['priority'];
  startDate: string | null;
  targetDate: string | null;
  estimateHours: string | null;
  milestoneId: string | null;
  cycleId: string | null;
  labelIds: string[];
};
type ItemPatch = Omit<UpdatePmWorkItemBody, 'expectedVersion'>;
type TextField = 'name' | 'description' | 'estimate';
const TEXT_FIELDS: readonly TextField[] = ['name', 'description', 'estimate'];
const AUTOSAVE_DELAY_MS = 600;
const ESTIMATE_PATTERN = /^\d{1,5}(\.\d{1,2})?$/;

function draftOf(item: PmWorkItemDto): ItemDraft {
  return {
    name: item.name,
    descriptionHtml: item.descriptionHtml,
    stateId: item.stateId,
    priority: item.priority,
    startDate: item.startDate,
    targetDate: item.targetDate,
    estimateHours: item.estimateHours,
    milestoneId: item.milestoneId,
    cycleId: item.cycleId,
    labelIds: [...item.labelIds],
  };
}

function estimateEqual(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return Number(a) === Number(b);
}

function sameLabelIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function sameDraft(a: ItemDraft, b: ItemDraft): boolean {
  return (
    a.name.trim() === b.name.trim() &&
    a.descriptionHtml === b.descriptionHtml &&
    a.stateId === b.stateId &&
    a.priority === b.priority &&
    a.startDate === b.startDate &&
    a.targetDate === b.targetDate &&
    estimateEqual(a.estimateHours, b.estimateHours) &&
    a.milestoneId === b.milestoneId &&
    a.cycleId === b.cycleId &&
    sameLabelIds(a.labelIds, b.labelIds)
  );
}

function diffPatch(
  local: ItemDraft,
  saved: ItemDraft,
  canProgress: boolean,
  canStructure: boolean,
): ItemPatch {
  const patch: ItemPatch = {};
  if (canProgress) {
    if (local.stateId !== saved.stateId) patch.stateId = local.stateId;
    if (local.descriptionHtml !== saved.descriptionHtml)
      patch.descriptionHtml = local.descriptionHtml;
  }
  if (canStructure) {
    const name = local.name.trim();
    if (name !== '' && name !== saved.name) patch.name = name;
    if (local.priority !== saved.priority) patch.priority = local.priority;
    if (!estimateEqual(local.estimateHours, saved.estimateHours)) {
      if (local.estimateHours === null || ESTIMATE_PATTERN.test(local.estimateHours))
        patch.estimateHours = local.estimateHours;
    }
    const datesValid =
      local.startDate === null || local.targetDate === null || local.startDate <= local.targetDate;
    if (datesValid) {
      if (local.startDate !== saved.startDate) patch.startDate = local.startDate;
      if (local.targetDate !== saved.targetDate) patch.targetDate = local.targetDate;
    }
    if (local.milestoneId !== saved.milestoneId) patch.milestoneId = local.milestoneId;
    if (local.cycleId !== saved.cycleId) patch.cycleId = local.cycleId;
    if (!sameLabelIds(local.labelIds, saved.labelIds)) patch.labelIds = local.labelIds;
  }
  return patch;
}

function PermissionHint({ reason, children }: { reason: string | null; children: ReactNode }) {
  return (
    <Tooltip content={reason}>
      <span
        className={reason ? styles.muted : undefined}
        tabIndex={reason ? 0 : undefined}
        aria-disabled={reason ? true : undefined}
      >
        {children}
      </span>
    </Tooltip>
  );
}

export function PmWorkItemDrawer({
  data,
  item,
  allItems,
  onClose,
  onSelectItem,
  onItemChange,
  onArchive,
  onConflict,
}: Props) {
  const { project, team, states, cycles, milestones, labels, capabilities } = data;
  const projectId = project.id;
  const { currentUserId, projectEditable, isProjectManager } = capabilities;
  const canEditStructure = projectEditable && capabilities.canWriteWorkItems;
  const canEditProgress = canProgressWorkItem(capabilities, item);
  const canEditMetadata = canEditProgress && canEditStructure;
  const readonlyReason = !projectEditable
    ? (readonlyProjectReason(project.status) ?? 'This project is read-only.')
    : null;
  const assignReason =
    readonlyReason ??
    (!isProjectManager
      ? PM_ONLY_ASSIGN_REASON
      : !capabilities.canAssignWorkItems
        ? 'You do not have permission to assign work items.'
        : null);
  const createReason = readonlyReason ?? (!canEditStructure ? CREATE_PERMISSION_REASON : null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [fields, setFields] = useState<ItemDraft>(() => draftOf(item));
  const fieldsRef = useRef(fields);
  const savedDraft = useRef<ItemDraft>(draftOf(item));
  const queuedDraft = useRef<ItemDraft>(draftOf(item));
  const versionRef = useRef(item.version);
  const itemIdRef = useRef(item.id);
  const aliveRef = useRef(true);
  const queueRef = useRef<
    Array<{ kind: 'patch'; patch: ItemPatch } | { kind: 'assign'; assigneeUserIds: string[] }>
  >([]);
  const runningRef = useRef(false);
  const haltedRef = useRef(false);
  const timersRef = useRef<Record<TextField, number | undefined>>({
    name: undefined,
    description: undefined,
    estimate: undefined,
  });
  const onItemChangeRef = useRef(onItemChange);
  const onConflictRef = useRef(onConflict);
  const [conflict, setConflict] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState('');
  const [files, setFiles] = useState<PmUploadedFile[] | null>(null);
  const [filesError, setFilesError] = useState('');
  const [reloadFiles, setReloadFiles] = useState(0);
  const [relations, setRelations] = useState<PmWorkItemRelation[] | null>(null);
  const [relationsError, setRelationsError] = useState('');
  const [reloadRelations, setReloadRelations] = useState(0);
  const [childName, setChildName] = useState('');
  const [target, setTarget] = useState('');
  const [relationType, setRelationType] = useState<PmRelationType>('relates_to');
  const [comments, setComments] = useState<PmWorkItemComment[] | null>(null);
  const [commentsError, setCommentsError] = useState('');
  const [reloadComments, setReloadComments] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const metadataForm = useId();
  const dateError =
    fields.startDate && fields.targetDate && fields.startDate > fields.targetDate
      ? 'Target date must be on or after start date.'
      : '';
  const hasUnsaved = !sameDraft(fields, draftOf(item));
  const teamName = (id: string) =>
    team.find((person) => person.userId === id)?.displayName ?? `Staff member · ${id.slice(-8)}`;
  const key = (entry: PmWorkItemDto) => formatWorkItemKey(project.code, entry.sequenceId);
  const candidates = team.filter((person) => !item.assigneeUserIds.includes(person.userId));
  const relatedItems = allItems.filter(
    (other) => other.projectId === projectId && other.id !== item.id,
  );

  const changeFiles = useCallback(
    (change: SetStateAction<PmUploadedFile[]>) => {
      setFiles((current) => {
        const base = current ?? [];
        return typeof change === 'function' ? change(base) : change;
      });
      setFilesError('');
    },
    [setFiles, setFilesError],
  );

  function clearDebounceTimers() {
    for (const field of TEXT_FIELDS) {
      const timer = timersRef.current[field];
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timersRef.current[field] = undefined;
      }
    }
  }

  function baselineDraft(): ItemDraft {
    return runningRef.current || queueRef.current.length > 0
      ? queuedDraft.current
      : savedDraft.current;
  }

  function applyFields(next: ItemDraft) {
    fieldsRef.current = next;
    setFields(next);
  }

  function conflictDetected(message?: string) {
    haltedRef.current = true;
    queueRef.current = [];
    queuedDraft.current = { ...savedDraft.current };
    clearDebounceTimers();
    if (aliveRef.current) {
      setConflict(true);
      setSaveStatus('error');
      if (message !== undefined) setSaveError(message);
    }
    onConflictRef.current();
  }

  async function runQueue() {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      while (aliveRef.current && queueRef.current.length > 0 && !haltedRef.current) {
        const op = queueRef.current.shift();
        if (op === undefined) break;
        const targetId = itemIdRef.current;
        setSaveStatus('saving');
        setSaveError('');
        try {
          const updated =
            op.kind === 'patch'
              ? await updateWorkItem(projectId, targetId, {
                  expectedVersion: versionRef.current,
                  ...op.patch,
                })
              : await assignWorkItem(projectId, targetId, {
                  expectedVersion: versionRef.current,
                  assigneeUserIds: op.assigneeUserIds,
                });
          if (!aliveRef.current || itemIdRef.current !== targetId) return;
          versionRef.current = updated.version;
          const saved = draftOf(updated);
          savedDraft.current = saved;
          if (queueRef.current.length === 0) queuedDraft.current = saved;
          onItemChangeRef.current(updated);
          if (op.kind === 'assign') toast.success('Assignees updated.');
          setSaveStatus('saved');
          setSaveError('');
        } catch (error) {
          if (!aliveRef.current || itemIdRef.current !== targetId) return;
          if (error instanceof PmClientError && error.status === 409) {
            conflictDetected(error.message);
            break;
          }
          queueRef.current = [];
          queuedDraft.current = { ...savedDraft.current };
          setSaveStatus('error');
          setSaveError(error instanceof Error ? error.message : 'Could not save changes.');
          break;
        }
      }
    } finally {
      runningRef.current = false;
      if (aliveRef.current && queueRef.current.length > 0 && !haltedRef.current) void runQueue();
    }
  }

  function enqueue(patch: ItemPatch) {
    if (!projectEditable || !canEditProgress || haltedRef.current) return;
    if (Object.keys(patch).length === 0) return;
    const base = baselineDraft();
    queuedDraft.current = {
      ...base,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.descriptionHtml !== undefined ? { descriptionHtml: patch.descriptionHtml } : {}),
      ...(patch.stateId !== undefined ? { stateId: patch.stateId } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
      ...(patch.targetDate !== undefined ? { targetDate: patch.targetDate } : {}),
      ...(patch.estimateHours !== undefined ? { estimateHours: patch.estimateHours } : {}),
      ...(patch.milestoneId !== undefined ? { milestoneId: patch.milestoneId } : {}),
      ...(patch.cycleId !== undefined ? { cycleId: patch.cycleId } : {}),
      ...(patch.labelIds !== undefined ? { labelIds: patch.labelIds } : {}),
    };
    queueRef.current.push({ kind: 'patch', patch });
    if (!runningRef.current) void runQueue();
    else setSaveStatus('saving');
  }

  function flushField(field: TextField) {
    const timer = timersRef.current[field];
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current[field] = undefined;
    }
    if (!projectEditable || !canEditProgress || haltedRef.current) return;
    const current = fieldsRef.current;
    const base = baselineDraft();
    if (field === 'name') {
      const name = current.name.trim();
      if (name === '' || name === base.name) return;
      enqueue({ name });
      return;
    }
    if (field === 'description') {
      if (current.descriptionHtml === base.descriptionHtml) return;
      enqueue({ descriptionHtml: current.descriptionHtml });
      return;
    }
    const estimate = current.estimateHours;
    if (estimate !== null && !ESTIMATE_PATTERN.test(estimate)) {
      setSaveStatus('error');
      setSaveError('Estimate hours must be a number with up to two decimal places.');
      return;
    }
    if (estimateEqual(estimate, base.estimateHours)) return;
    enqueue({ estimateHours: estimate });
  }

  function scheduleField(field: TextField) {
    const existing = timersRef.current[field];
    if (existing !== undefined) window.clearTimeout(existing);
    timersRef.current[field] = window.setTimeout(() => {
      timersRef.current[field] = undefined;
      flushField(field);
    }, AUTOSAVE_DELAY_MS);
  }

  function updateDate(key: 'startDate' | 'targetDate', value: string | null) {
    const next: ItemDraft =
      key === 'startDate'
        ? { ...fieldsRef.current, startDate: value }
        : { ...fieldsRef.current, targetDate: value };
    applyFields(next);
    if (next.startDate && next.targetDate && next.startDate > next.targetDate) return;
    const base = baselineDraft();
    const patch: ItemPatch = {};
    if (next.startDate !== base.startDate) patch.startDate = next.startDate;
    if (next.targetDate !== base.targetDate) patch.targetDate = next.targetDate;
    enqueue(patch);
  }

  function resolveConflict(discard: boolean) {
    const latest = draftOf(item);
    versionRef.current = item.version;
    savedDraft.current = latest;
    queuedDraft.current = latest;
    haltedRef.current = false;
    setConflict(false);
    setSaveStatus('idle');
    setSaveError('');
    if (discard) {
      applyFields(latest);
      return;
    }
    const patch = diffPatch(fieldsRef.current, latest, canEditProgress, canEditStructure);
    enqueue(patch);
  }

  useEffect(() => {
    onItemChangeRef.current = onItemChange;
  }, [onItemChange]);

  useEffect(() => {
    onConflictRef.current = onConflict;
  }, [onConflict]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      haltedRef.current = true;
      queueRef.current = [];
      clearDebounceTimers();
    };
  }, []);

  useEffect(() => {
    if (itemIdRef.current === item.id) return;
    itemIdRef.current = item.id;
    haltedRef.current = false;
    queueRef.current = [];
    clearDebounceTimers();
    versionRef.current = item.version;
    const fresh = draftOf(item);
    savedDraft.current = fresh;
    queuedDraft.current = fresh;
    fieldsRef.current = fresh;
    setFields(fresh);
    setConflict(false);
    setSaveStatus('idle');
    setSaveError('');
    setFiles(null);
    setFilesError('');
    setRelations(null);
    setRelationsError('');
    setComments(null);
    setCommentsError('');
    setChildName('');
    setTarget('');
    setComment('');
  }, [item]);

  useEffect(() => {
    if (item.version <= versionRef.current) return;
    versionRef.current = item.version;
    const external = draftOf(item);
    const clean = sameDraft(fieldsRef.current, savedDraft.current);
    savedDraft.current = external;
    if (!runningRef.current && queueRef.current.length === 0) queuedDraft.current = external;
    if (clean) {
      fieldsRef.current = external;
      setFields(external);
    }
  }, [item]);

  useEffect(() => {
    let active = true;
    listWorkItemDocuments(projectId, item.id)
      .then((result) => {
        if (active) setFiles(result);
      })
      .catch((error: unknown) => {
        if (active)
          setFilesError(error instanceof Error ? error.message : 'Could not load attachments.');
      });
    return () => {
      active = false;
    };
  }, [projectId, item.id, reloadFiles]);

  useEffect(() => {
    let active = true;
    listWorkItemRelations(projectId, item.id)
      .then((result) => {
        if (active) setRelations(result);
      })
      .catch((error: unknown) => {
        if (active)
          setRelationsError(error instanceof Error ? error.message : 'Could not load relations.');
      });
    return () => {
      active = false;
    };
  }, [projectId, item.id, reloadRelations]);

  useEffect(() => {
    let active = true;
    listWorkItemComments(projectId, item.id)
      .then((result) => {
        if (active) {
          setComments(result);
          setCommentsError('');
        }
      })
      .catch((error: unknown) => {
        if (active)
          setCommentsError(error instanceof Error ? error.message : 'Could not load comments.');
      });
    return () => {
      active = false;
    };
  }, [projectId, item.id, reloadComments]);

  async function mutate(action: () => Promise<void>, success: string) {
    if (lock.current || !projectEditable) return false;
    lock.current = true;
    setBusy(true);
    try {
      await action();
      toast.success(success);
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save changes.');
      if (error instanceof PmClientError && error.status === 409) conflictDetected(error.message);
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function assign(ids: string[]) {
    if (assignReason || haltedRef.current) return;
    queueRef.current.push({ kind: 'assign', assigneeUserIds: ids });
    if (!runningRef.current) void runQueue();
    else setSaveStatus('saving');
  }

  return (
    <Drawer.Root
      open
      onOpenChange={(open) => {
        if (!open && !lock.current) onClose();
      }}
    >
      <Drawer.Portal>
        <Drawer.Overlay className={styles.overlay} />
        <Drawer.Content
          className={styles.panel}
          ref={setContainer}
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest('[role="listbox"], [aria-expanded="true"]')
            )
              event.preventDefault();
          }}
        >
          <PopoverContainerContext value={container ?? undefined}>
            <header className={styles.header}>
              <Drawer.Title className={styles.key}>{key(item)}</Drawer.Title>
              <div className={styles.actions}>
                {canEditStructure && (
                  <ConfirmDialog
                    destructive
                    title="Archive work item?"
                    description={`Remove “${item.name}” from the board.`}
                    confirmLabel="Archive"
                    trigger={
                      <Button size="small" variant="ghost" disabled={busy}>
                        Archive
                      </Button>
                    }
                    onConfirm={() =>
                      mutate(async () => {
                        await archiveWorkItem(projectId, item.id);
                        onArchive(item.id);
                      }, 'Work item archived.')
                    }
                  />
                )}
                <Drawer.Close asChild>
                  <Button variant="ghost" size="small" aria-label="Close work item" disabled={busy}>
                    <Icon name="x" size={18} />
                  </Button>
                </Drawer.Close>
              </div>
              {canEditMetadata ? (
                <Input
                  className={styles.title}
                  aria-label="Work item title"
                  form={metadataForm}
                  value={fields.name}
                  required
                  maxLength={500}
                  disabled={busy}
                  onChange={(e) => {
                    applyFields({ ...fieldsRef.current, name: e.target.value });
                    scheduleField('name');
                  }}
                  onBlur={() => flushField('name')}
                />
              ) : (
                <h3 className={styles.title}>{item.name}</h3>
              )}
            </header>
            <div className={styles.body}>
              {conflict && (
                <Alert
                  tone="warning"
                  role="alert"
                  actions={
                    <>
                      <Button
                        size="small"
                        variant="secondary"
                        onClick={() => resolveConflict(true)}
                      >
                        Discard unsaved edits
                      </Button>
                      {hasUnsaved && (
                        <Button
                          size="small"
                          variant="secondary"
                          onClick={() => resolveConflict(false)}
                        >
                          Keep edits against latest version
                        </Button>
                      )}
                    </>
                  }
                >
                  This work item was updated elsewhere. Review the latest values, or discard your
                  unsaved edits.
                </Alert>
              )}
              <form
                noValidate
                id={metadataForm}
                className={styles.grid}
                onSubmit={(event) => event.preventDefault()}
              >
                <Field label="State">
                  {(control) => (
                    <Select
                      {...control}
                      options={states.map((s) => ({ value: s.id, label: s.name }))}
                      disabled={!canEditProgress || busy}
                      value={fields.stateId}
                      onChange={(e) => {
                        const value = e.target.value;
                        applyFields({ ...fieldsRef.current, stateId: value });
                        if (value !== baselineDraft().stateId) enqueue({ stateId: value });
                      }}
                    />
                  )}
                </Field>
                <Field label="Priority">
                  {(control) => (
                    <Select
                      {...control}
                      options={PM_PRIORITIES.map((value) => ({
                        value,
                        label: priorityLabel(value),
                      }))}
                      disabled={!canEditMetadata || busy}
                      value={fields.priority}
                      onChange={(e) => {
                        const value = PM_PRIORITIES.find((p) => p === e.target.value) ?? 'none';
                        applyFields({ ...fieldsRef.current, priority: value });
                        if (value !== baselineDraft().priority) enqueue({ priority: value });
                      }}
                    />
                  )}
                </Field>
                <Field label="Start date">
                  {(control) => (
                    <DatePicker
                      {...control}
                      value={fields.startDate ?? ''}
                      max={fields.targetDate ?? undefined}
                      disabled={!canEditMetadata || busy}
                      popoverContainer={container ?? undefined}
                      onChange={(value) => updateDate('startDate', value || null)}
                    />
                  )}
                </Field>
                <Field label="Target date" error={dateError}>
                  {(control) => (
                    <DatePicker
                      {...control}
                      value={fields.targetDate ?? ''}
                      min={fields.startDate ?? undefined}
                      disabled={!canEditMetadata || busy}
                      popoverContainer={container ?? undefined}
                      onChange={(value) => updateDate('targetDate', value || null)}
                    />
                  )}
                </Field>
                <Field label="Estimate hours">
                  {(control) => (
                    <Input
                      {...control}
                      type="number"
                      min="0"
                      max="99999.99"
                      step="0.01"
                      value={fields.estimateHours ?? ''}
                      disabled={!canEditMetadata || busy}
                      onChange={(e) => {
                        applyFields({
                          ...fieldsRef.current,
                          estimateHours: e.target.value || null,
                        });
                        scheduleField('estimate');
                      }}
                      onBlur={() => flushField('estimate')}
                    />
                  )}
                </Field>
                <Field label="Milestone">
                  {(control) => (
                    <Select
                      {...control}
                      value={fields.milestoneId ?? ''}
                      disabled={!canEditMetadata || busy}
                      options={[
                        { value: '', label: 'No milestone' },
                        ...milestones.map((m) => ({ value: m.id, label: m.title })),
                      ]}
                      onChange={(e) => {
                        const value = e.target.value || null;
                        applyFields({ ...fieldsRef.current, milestoneId: value });
                        if (value !== baselineDraft().milestoneId) enqueue({ milestoneId: value });
                      }}
                    />
                  )}
                </Field>
                <Field label="Cycle">
                  {(control) => (
                    <Select
                      {...control}
                      value={fields.cycleId ?? ''}
                      disabled={!canEditMetadata || busy}
                      options={[
                        { value: '', label: 'No cycle' },
                        ...cycles.map((c) => ({ value: c.id, label: c.name })),
                      ]}
                      onChange={(e) => {
                        const value = e.target.value || null;
                        applyFields({ ...fieldsRef.current, cycleId: value });
                        if (value !== baselineDraft().cycleId) enqueue({ cycleId: value });
                      }}
                    />
                  )}
                </Field>
                <fieldset className={styles.labelField} disabled={!canEditMetadata || busy}>
                  <legend>Labels</legend>
                  <MultiSelect
                    name="labels"
                    label="Labels"
                    value={fields.labelIds}
                    allLabel="No labels"
                    pluralLabel="labels"
                    options={labels.map((l) => ({ value: l.id, label: l.name }))}
                    onChange={(value) => {
                      applyFields({ ...fieldsRef.current, labelIds: value });
                      if (!sameLabelIds(value, baselineDraft().labelIds))
                        enqueue({ labelIds: value });
                    }}
                  />
                </fieldset>
              </form>
              <section className={styles.section}>
                <h3>Assignees</h3>
                <div className={styles.chips}>
                  {item.assigneeUserIds.map((id) => (
                    <span key={id} className={styles.chip}>
                      {teamName(id)}
                      <PermissionHint reason={assignReason}>
                        <button
                          type="button"
                          aria-label={`Remove ${teamName(id)}`}
                          disabled={Boolean(assignReason) || busy}
                          onClick={() =>
                            assign(item.assigneeUserIds.filter((current) => current !== id))
                          }
                        >
                          <Icon name="x" size={14} />
                        </button>
                      </PermissionHint>
                    </span>
                  ))}
                </div>
                <PermissionHint reason={assignReason}>
                  <MemberPicker
                    label="Add assignee"
                    placeholder="Add assignee"
                    value=""
                    people={candidates.map((p) => ({
                      id: p.userId,
                      name: p.displayName,
                      role: p.jobTitle,
                      group: p.department,
                    }))}
                    disabled={Boolean(assignReason) || busy}
                    onChange={(id) => {
                      if (candidates.some((p) => p.userId === id))
                        assign([...item.assigneeUserIds, id]);
                    }}
                  />
                </PermissionHint>
              </section>
              <section className={styles.section}>
                <h3>Description</h3>
                {canEditProgress ? (
                  <div
                    onBlur={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget)) flushField('description');
                    }}
                  >
                    <RichTextEditor
                      label="Description"
                      value={fields.descriptionHtml}
                      onChange={(html) => {
                        applyFields({ ...fieldsRef.current, descriptionHtml: html });
                        scheduleField('description');
                      }}
                      disabled={busy}
                      maxChars={200000}
                    />
                  </div>
                ) : (
                  <RichText value={item.descriptionHtml} />
                )}
              </section>
              <section className={styles.section}>
                <h3>Sub-items</h3>
                {allItems
                  .filter((other) => other.parentId === item.id)
                  .map((child) => (
                    <Button
                      key={child.id}
                      variant="tertiary"
                      disabled={busy}
                      onClick={() => onSelectItem(child)}
                    >
                      {key(child)} · {child.name}
                    </Button>
                  ))}
                <PermissionHint reason={createReason}>
                  <form
                    noValidate
                    className={styles.inlineForm}
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (createReason || !childName.trim()) return;
                      void mutate(async () => {
                        onItemChange(
                          await createWorkItem(projectId, {
                            name: childName.trim(),
                            parentId: item.id,
                          }),
                        );
                        setChildName('');
                      }, 'Sub-item created.');
                    }}
                  >
                    <Input
                      aria-label="Sub-item title"
                      placeholder="Sub-item title"
                      maxLength={500}
                      value={childName}
                      disabled={Boolean(createReason) || busy}
                      onChange={(e) => setChildName(e.target.value)}
                    />
                    <Button
                      type="submit"
                      variant="secondary"
                      disabled={Boolean(createReason) || busy || !childName.trim()}
                    >
                      Add sub-item
                    </Button>
                  </form>
                </PermissionHint>
              </section>
              <section className={styles.section}>
                <h3>Relations</h3>
                <p>Relations are saved straight away.</p>
                {relationsError ? (
                  <div role="alert">
                    {relationsError}{' '}
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setRelationsError('');
                        setReloadRelations((n) => n + 1);
                      }}
                    >
                      Retry
                    </Button>
                  </div>
                ) : relations === null ? (
                  <p role="status">Loading relations…</p>
                ) : null}
                {(relations ?? []).map((relation) => (
                  <div key={relation.id} className={styles.row}>
                    <span>
                      {relation.relationType.replaceAll('_', ' ')} ·{' '}
                      {relatedItems.find((other) => other.id === relation.relatedWorkItemId)
                        ?.name ?? relation.relatedWorkItemId}
                    </span>
                    {canEditStructure && (
                      <ConfirmDialog
                        destructive
                        title="Remove relation?"
                        confirmLabel="Remove relation"
                        trigger={
                          <Button variant="ghost" size="small" disabled={busy}>
                            Remove relation
                          </Button>
                        }
                        onConfirm={() =>
                          mutate(async () => {
                            await removeWorkItemRelation(projectId, item.id, {
                              relatedWorkItemId: relation.relatedWorkItemId,
                              relationType: relation.relationType,
                            });
                            setRelations((current) =>
                              (current ?? []).filter((r) => r.id !== relation.id),
                            );
                          }, 'Relation removed.')
                        }
                      />
                    )}
                  </div>
                ))}
                {canEditStructure && (
                  <form
                    noValidate
                    className={styles.grid}
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!target || relations === null) return;
                      void mutate(async () => {
                        const relation = await setWorkItemRelation(projectId, item.id, {
                          relatedWorkItemId: target,
                          relationType,
                        });
                        setRelations((current) => [
                          ...(current ?? []).filter((r) => r.id !== relation.id),
                          relation,
                        ]);
                        setTarget('');
                      }, 'Relation added.');
                    }}
                  >
                    <Field label="Relation type">
                      {(control) => (
                        <Select
                          {...control}
                          disabled={busy}
                          value={relationType}
                          options={PM_RELATION_TYPES.map((value) => ({
                            value,
                            label: value.replaceAll('_', ' '),
                          }))}
                          onChange={(e) => {
                            const next = PM_RELATION_TYPES.find((t) => t === e.target.value);
                            if (next) setRelationType(next);
                          }}
                        />
                      )}
                    </Field>
                    <Field label="Related work item">
                      {(control) => (
                        <Select
                          {...control}
                          disabled={busy}
                          required
                          value={target}
                          options={[
                            { value: '', label: 'Choose work item' },
                            ...relatedItems.map((other) => ({
                              value: other.id,
                              label: key(other) + ' · ' + other.name,
                            })),
                          ]}
                          onChange={(e) => setTarget(e.target.value)}
                        />
                      )}
                    </Field>
                    <Button
                      variant="secondary"
                      type="submit"
                      disabled={busy || !target || relations === null}
                    >
                      Add relation
                    </Button>
                  </form>
                )}
              </section>
              <section className={styles.section}>
                <h3>Attachments</h3>
                {filesError ? (
                  <div role="alert">
                    {filesError}{' '}
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setFilesError('');
                        setReloadFiles((n) => n + 1);
                      }}
                    >
                      Retry
                    </Button>
                  </div>
                ) : files === null ? (
                  <p role="status">Loading attachments…</p>
                ) : null}
                <PmDocumentUpload
                  projectId={projectId}
                  ownerType="pm_work_item"
                  ownerId={item.id}
                  files={files ?? []}
                  onFilesChange={changeFiles}
                  disabled={files === null || !canUploadToWorkItem(capabilities, item)}
                />
              </section>
              <section className={styles.section}>
                <h3>Internal staff comments (not visible to customer).</h3>
                {commentsError ? (
                  <div role="alert">
                    {commentsError}{' '}
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setCommentsError('');
                        setReloadComments((n) => n + 1);
                      }}
                    >
                      Retry
                    </Button>
                  </div>
                ) : comments === null ? (
                  <p role="status">Loading comments…</p>
                ) : null}
                {comments?.map((entry) => (
                  <article key={entry.id}>
                    <div className={styles.row}>
                      <strong>{teamName(entry.authorUserId)}</strong>
                      <time dateTime={entry.createdAt}>
                        {new Date(entry.createdAt).toLocaleString(undefined, {
                          timeZone: 'Asia/Kathmandu',
                        })}
                      </time>
                      {entry.authorUserId === currentUserId && (
                        <ConfirmDialog
                          destructive
                          title="Delete comment?"
                          description="This comment will be removed from the work item."
                          confirmLabel="Delete comment"
                          trigger={
                            <Button
                              size="small"
                              variant="ghost"
                              disabled={!canEditProgress || busy}
                            >
                              Delete comment
                            </Button>
                          }
                          onConfirm={() =>
                            mutate(async () => {
                              await deleteWorkItemComment(projectId, item.id, entry.id);
                              setComments(
                                (entries) => entries?.filter((c) => c.id !== entry.id) ?? null,
                              );
                            }, 'Comment deleted.')
                          }
                        />
                      )}
                    </div>
                    <RichText value={entry.commentHtml} />
                  </article>
                ))}
                {canEditProgress && (
                  <form
                    noValidate
                    className={styles.section}
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!comment.trim() || comments === null) return;
                      void mutate(async () => {
                        const entry = await addWorkItemComment(projectId, item.id, {
                          commentHtml: comment,
                        });
                        setComments((entries) => [...(entries ?? []), entry]);
                        setComment('');
                      }, 'Comment added.');
                    }}
                  >
                    <RichTextEditor
                      label="New comment"
                      value={comment}
                      onChange={setComment}
                      maxChars={200000}
                      disabled={busy}
                    />
                    <Button
                      type="submit"
                      variant="secondary"
                      disabled={busy || !comment.trim() || comments === null}
                    >
                      Add comment
                    </Button>
                  </form>
                )}
              </section>
            </div>
            <footer className={styles.footer}>
              {saveStatus !== 'idle' && (
                <span
                  className={styles.saveStatus}
                  role={saveStatus === 'error' ? 'alert' : 'status'}
                  aria-live="polite"
                >
                  {saveStatus === 'saving'
                    ? 'Saving…'
                    : saveStatus === 'saved'
                      ? 'Saved'
                      : saveError || 'Could not save changes.'}
                </span>
              )}
              <Drawer.Close asChild>
                <Button variant="secondary" disabled={busy}>
                  Close
                </Button>
              </Drawer.Close>
            </footer>
          </PopoverContainerContext>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
