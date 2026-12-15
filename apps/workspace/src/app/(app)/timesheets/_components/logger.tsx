'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { entryHours, TimesheetEntryInputSchema, type TimeUnit } from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, useExclusiveOpen } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Select, Textarea } from '@/components/ui/field';
import { DecimalInput } from '@/components/ui/number-input';
import { Panel } from '@/components/ui/panel';
import { toast } from '@/components/ui/toast';
import {
  clearDraft,
  loadDraft,
  localDraftKey,
  readDraftSnapshot,
  saveDraft,
} from '@/lib/local-draft';
import { saveEntryAction, workItemsAction, projectOptionsAction } from '../actions';
import { UNIT_LABELS, type EntryRow, type ProjectOption } from '../types';
import styles from './timesheets.module.css';

const noSubscription = () => () => {};
const noDraftOnServer = () => null;

export function Logger({
  today,
  workdayHours,
  projects,
  edit,
  onSaved,
  onCancel,
  draftOwner,
}: {
  today: string;
  workdayHours: string;
  projects: ProjectOption[];
  edit: EntryRow | null;
  onSaved: () => void;
  onCancel: () => void;
  /** Keep a new entry's unsent description on this device for this person. */
  draftOwner?: string | undefined;
}) {
  const [projectId, setProjectId] = useState(edit?.projectId ?? '');
  const [projectQuery, setProjectQuery] = useState('');
  const [projectMatches, setProjectMatches] = useState<ProjectOption[]>([]);
  const [projectError, setProjectError] = useState<string>();
  const [chosenProject, setChosenProject] = useState<ProjectOption | undefined>(() =>
    projects.find((project) => project.id === edit?.projectId),
  );
  const [workItemId, setWorkItemId] = useState(edit?.workItemId ?? '');
  const [workItems, setWorkItems] = useState<ProjectOption[]>([]);
  const [workError, setWorkError] = useState<string>();
  const [date, setDate] = useState(edit?.workDate ?? today);
  const [unit, setUnit] = useState<TimeUnit>(edit?.unit ?? 'hours');
  const [quantity, setQuantity] = useState(edit?.unit === 'hours' ? edit.quantity : '');
  const [billable, setBillable] = useState(edit?.billable ?? true);
  const [descriptionOverride, setDescriptionOverride] = useState<string | null>(null);
  const draftKey =
    draftOwner && edit === null ? localDraftKey('timesheet.description', draftOwner, 'new') : null;
  // The server render uses null; after hydration a snapshot restores local text without an effect.
  const keptDescription = useSyncExternalStore(
    noSubscription,
    () => (draftKey === null ? null : readDraftSnapshot(draftKey)),
    noDraftOnServer,
  );
  const description = descriptionOverride ?? keptDescription ?? edit?.description ?? '';
  useEffect(() => {
    if (draftKey) loadDraft(draftKey);
  }, [draftKey]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const key = useRef<{ body: string; key: string } | null>(null);
  const open = useExclusiveOpen();
  const effectiveQuantity = unit === 'hours' ? quantity : '1';
  const hours = /^\d{1,3}(\.\d{1,2})?$/.test(effectiveQuantity)
    ? entryHours(unit, effectiveQuantity, workdayHours)
    : '—';
  useEffect(() => {
    if (!projectId) return;
    let current = true;
    void workItemsAction(projectId)
      .then((result) => {
        if (!current) return;
        setWorkItems(result.items);
        setWorkError(result.error);
      })
      .catch(() => {
        if (current)
          setWorkError('Work items could not be loaded. Choose a project again to retry.');
      });
    return () => {
      current = false;
    };
  }, [projectId]);
  useEffect(() => {
    if (!projectQuery.trim()) return;
    let current = true;
    const timer = setTimeout(() => {
      void projectOptionsAction(projectQuery)
        .then((result) => {
          if (!current) return;
          setProjectMatches(result.items);
          setProjectError(result.error);
        })
        .catch(() => {
          if (current) setProjectError('Projects could not be loaded. Try searching again.');
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [projectQuery]);
  const visibleProjects = projectQuery.trim() ? projectMatches : projects;
  const retained =
    chosenProject ??
    (edit && projectId === edit.projectId
      ? { id: edit.projectId, label: edit.projectCode, disabled: true }
      : undefined);
  const projectOptions =
    retained && !visibleProjects.some((project) => project.id === retained.id)
      ? [...visibleProjects, retained]
      : visibleProjects;
  const itemOptions =
    workItemId &&
    !workItems.some((item) => item.id === workItemId) &&
    edit?.workItemId === workItemId
      ? [...workItems, { id: workItemId, label: edit.workItemName ?? 'Unavailable work item' }]
      : workItems;
  async function save() {
    if (busy) return;
    const parsed = TimesheetEntryInputSchema.safeParse({
      projectId,
      workItemId: workItemId || null,
      workDate: date,
      unit,
      quantity: effectiveQuantity,
      billable,
      description,
    });
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.path[0] === 'projectId'
          ? 'Choose a project.'
          : parsed.error.issues[0]?.path[0] === 'description'
            ? 'Enter a description.'
            : 'Check the date and quantity.',
      );
      return;
    }
    setBusy(true);
    setError(undefined);
    const body = JSON.stringify(parsed.data);
    if (key.current?.body !== body) key.current = { body, key: crypto.randomUUID() };
    try {
      const result = await saveEntryAction(
        parsed.data,
        key.current.key,
        edit ? { id: edit.id, version: edit.version } : undefined,
      );
      if (result.error) {
        setError(result.error);
        return;
      }
      if (draftKey) clearDraft(draftKey);
      toast.success(edit ? 'Entry updated' : 'Draft saved');
      onSaved();
    } catch {
      setError('Could not save the entry. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title={edit ? 'Edit entry' : 'Log time'}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className={styles.formGrid}>
          <Field label="Project" error={projectError}>
            {(control) => (
              <Combobox
                id={control.id}
                labelledBy={control['aria-labelledby']}
                options={projectOptions}
                value={projectId}
                onChange={(id) => {
                  setProjectId(id);
                  setChosenProject(projectOptions.find((project) => project.id === id));
                  setWorkItemId('');
                  setWorkItems([]);
                  setWorkError(undefined);
                }}
                open={open.isOpen('project')}
                onOpenChange={(value) => {
                  open.setOpen('project', value);
                  if (!value) setProjectQuery('');
                }}
                onInputChange={(query) => {
                  setProjectQuery(query);
                  setProjectError(undefined);
                  setProjectMatches([]);
                }}
                placeholder="Search projects"
                searchIcon
                required
                disabled={busy}
              />
            )}
          </Field>
          <Field label="Work item" optional>
            {(control) => (
              <Combobox
                id={control.id}
                labelledBy={control['aria-labelledby']}
                options={itemOptions}
                value={workItemId}
                onChange={setWorkItemId}
                open={open.isOpen('item')}
                onOpenChange={(value) => open.setOpen('item', value)}
                placeholder="None"
                emptyText="No work items on this project"
                searchIcon
                disabled={busy || !projectId}
              />
            )}
          </Field>
          <Field label="Date">
            {(control) => (
              <DatePicker {...control} value={date} onChange={setDate} required disabled={busy} />
            )}
          </Field>
          <Field label="Unit">
            {(control) => (
              <Select
                {...control}
                name="unit"
                options={Object.entries(UNIT_LABELS).map(([value, label]) => ({ value, label }))}
                value={unit}
                onChange={(event) => setUnit(event.target.value as TimeUnit)}
                disabled={busy}
              />
            )}
          </Field>
          {unit === 'hours' && (
            <Field label="Quantity">
              {(control) => (
                <DecimalInput
                  {...control}
                  value={quantity}
                  onValueChange={setQuantity}
                  intDigits={2}
                  scale={2}
                  max="24"
                  required
                  disabled={busy}
                  placeholder="2.5"
                />
              )}
            </Field>
          )}
          <div className={styles.preview} aria-live="polite">
            = {hours} h (a full day is {Number(workdayHours).toFixed(2)} h)
          </div>
          <label className={styles.checkLabel}>
            <Checkbox checked={billable} onCheckedChange={setBillable} disabled={busy} /> Billable
          </label>
          <Field label="Description" className={styles.wide ?? ''}>
            {(control) => (
              <Textarea
                {...control}
                value={description}
                onChange={(event) => {
                  setDescriptionOverride(event.target.value);
                  if (draftKey) saveDraft(draftKey, event.target.value);
                }}
                required
                maxLength={2000}
                placeholder="Describe the work completed"
                disabled={busy}
              />
            )}
          </Field>
        </div>
        {workError && (
          <Alert tone="error" role="alert">
            {workError}
          </Alert>
        )}
        {error && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
        <div className={styles.actions}>
          {edit && (
            <Button variant="secondary" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : edit ? 'Save changes' : 'Save draft'}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
