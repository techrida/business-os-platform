'use client';

import { CreatePmWorkItemBodySchema, PM_PRIORITIES } from '@bos/contracts';
import { useId, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import { MemberPicker } from '@/components/ui/member-picker';
import { MultiSelect } from '@/components/ui/multi-select';
import { RichTextEditor } from '@/components/ui/rich-text-editor';
import { Select } from '@/components/ui/select';
import { Tooltip } from '@/components/ui/tooltip';
import { createWorkItem, PmClientError } from './pm-client';
import type { PmBoardInitialData, PmWorkItemDto } from './pm-types';
import { priorityLabel } from './pm-view-model';
import styles from './pm-create-work-item-dialog.module.css';

interface Props {
  data: PmBoardInitialData;
  onClose: () => void;
  onCreated: (item: PmWorkItemDto) => void;
  onConflict: () => void;
}

export function PmCreateWorkItemDialog({ data, onClose, onCreated, onConflict }: Props) {
  const { states, team, capabilities, milestones, cycles, labels } = data;
  const formId = useId();
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [description, setDescription] = useState('');
  const [startDate, setStartDate] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [assigneeUserIds, setAssignees] = useState<string[]>([]);
  const canCreate =
    capabilities.projectEditable && capabilities.isProjectManager && capabilities.canWriteWorkItems;
  const assignReason = !capabilities.canAssignWorkItems
    ? 'You need permission to assign work items.'
    : assigneeUserIds.length >= 20
      ? 'A work item can have up to 20 assignees.'
      : '';
  const dateError =
    startDate && targetDate && startDate > targetDate
      ? 'The target date must be on or after the start date.'
      : '';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !canCreate || dateError) return;
    const fields = new FormData(event.currentTarget);
    const parsed = CreatePmWorkItemBodySchema.safeParse({
      name: fields.get('name'),
      descriptionHtml: description,
      stateId: fields.get('stateId') || undefined,
      priority: fields.get('priority'),
      estimateHours: fields.get('estimateHours') || null,
      milestoneId: fields.get('milestoneId') || null,
      cycleId: fields.get('cycleId') || null,
      startDate: startDate || null,
      targetDate: targetDate || null,
      labelIds,
      assigneeUserIds,
    });
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? 'Check the work item fields.');
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      const created = await createWorkItem(data.project.id, parsed.data);
      onCreated(created);
      toast.success('Work item created.');
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not create the work item.');
      if (error instanceof PmClientError && error.status === 409) onConflict();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="New work item"
      size="large"
      locked={busy}
      closeOnOutsideClick={false}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={!canCreate || busy || !!dateError}
            aria-busy={busy}
          >
            {busy ? 'Creating…' : 'Create work item'}
          </Button>
        </>
      }
    >
      <form noValidate id={formId} onSubmit={(event) => void submit(event)} className={styles.form}>
        <Field label="Title">
          {(control) => <Input {...control} name="name" required maxLength={500} />}
        </Field>
        <div className={styles.row}>
          <Field label="State">
            {(control) => (
              <Select
                {...control}
                name="stateId"
                required
                defaultValue={states.find((state) => state.isDefault)?.id ?? states[0]?.id}
                options={states.map((state) => ({ value: state.id, label: state.name }))}
              />
            )}
          </Field>
          <Field label="Priority">
            {(control) => (
              <Select
                {...control}
                name="priority"
                defaultValue="none"
                options={PM_PRIORITIES.map((value) => ({ value, label: priorityLabel(value) }))}
              />
            )}
          </Field>
        </div>
        <Field label="Description" optional>
          {(control) => (
            <RichTextEditor
              {...control}
              value={description}
              onChange={setDescription}
              maxChars={200000}
            />
          )}
        </Field>
        <div className={styles.row}>
          <Field label="Start date" optional>
            {(control) => (
              <DatePicker
                {...control}
                value={startDate}
                onChange={setStartDate}
                max={targetDate || undefined}
              />
            )}
          </Field>
          <Field label="Target date" error={dateError} optional>
            {(control) => (
              <DatePicker
                {...control}
                value={targetDate}
                onChange={setTargetDate}
                min={startDate || undefined}
              />
            )}
          </Field>
        </div>
        <Field label="Estimate hours" optional>
          {(control) => (
            <Input
              {...control}
              name="estimateHours"
              type="number"
              min="0"
              max="99999.99"
              step="0.01"
            />
          )}
        </Field>
        <div className={styles.row}>
          <Field label="Milestone" optional>
            {(control) => (
              <Select {...control} name="milestoneId" defaultValue="">
                <option value="">No milestone</option>
                {milestones.map((milestone) => (
                  <option key={milestone.id} value={milestone.id}>
                    {milestone.title}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Cycle" optional>
            {(control) => (
              <Select {...control} name="cycleId" defaultValue="">
                <option value="">No cycle</option>
                {cycles.map((cycle) => (
                  <option key={cycle.id} value={cycle.id}>
                    {cycle.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Labels" optional>
          {() => (
            <MultiSelect
              name="labelIds"
              label="Labels"
              allLabel="No labels"
              pluralLabel="labels"
              value={labelIds}
              onChange={setLabelIds}
              options={labels.map((label) => ({ value: label.id, label: label.name }))}
            />
          )}
        </Field>
        <Field label="Assignees" optional>
          {(control) => (
            <>
              {assigneeUserIds.length > 0 && (
                <div className={styles.chips}>
                  {team
                    .filter((member) => assigneeUserIds.includes(member.userId))
                    .map((member) => (
                      <Badge key={member.userId}>
                        {member.displayName}
                        <button
                          type="button"
                          className={styles.remove}
                          aria-label={`Remove ${member.displayName}`}
                          onClick={() =>
                            setAssignees((ids) => ids.filter((id) => id !== member.userId))
                          }
                        >
                          <Icon name="x" size={14} />
                        </button>
                      </Badge>
                    ))}
                </div>
              )}
              <Tooltip content={assignReason}>
                <div tabIndex={assignReason ? 0 : undefined}>
                  <MemberPicker
                    labelledBy={control['aria-labelledby']}
                    describedBy={control['aria-describedby']}
                    disabled={!!assignReason}
                    value=""
                    placeholder="Find a team member"
                    people={team
                      .filter((member) => !assigneeUserIds.includes(member.userId))
                      .map((member) => ({
                        id: member.userId,
                        name: member.displayName,
                        role: member.jobTitle ?? member.projectRole,
                        group: member.department,
                      }))}
                    onChange={(id) => {
                      if (id && !assignReason && team.some((member) => member.userId === id))
                        setAssignees((ids) => (ids.includes(id) ? ids : [...ids, id]));
                    }}
                  />
                </div>
              </Tooltip>
            </>
          )}
        </Field>
      </form>
    </Dialog>
  );
}
