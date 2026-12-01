'use client';

import * as Drawer from '@radix-ui/react-dialog';
import { PM_PRIORITIES, PM_RELATION_TYPES, type UpdatePmWorkItemBody } from '@bos/contracts';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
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
  formatWorkItemKey,
  PM_ONLY_ASSIGN_REASON,
  PM_ONLY_CREATE_REASON,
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

type SessionData = { files: PmUploadedFile[]; relations: PmWorkItemRelation[] };
function makeItemSession() {
  let current: SessionData = { files: [], relations: [] };
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    update(change: Partial<SessionData>) {
      current = { ...current, ...change };
      listeners.forEach((notify) => notify());
    },
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}
const boardSessions = new WeakMap<
  Props['data']['project'],
  Map<string, ReturnType<typeof makeItemSession>>
>();
function getItemSession(project: Props['data']['project'], itemId: string) {
  let items = boardSessions.get(project);
  if (!items) {
    items = new Map();
    boardSessions.set(project, items);
  }
  let session = items.get(itemId);
  if (!session) {
    session = makeItemSession();
    items.set(itemId, session);
  }
  return session;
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
  const createReason =
    readonlyReason ??
    (!isProjectManager
      ? PM_ONLY_CREATE_REASON
      : !canEditStructure
        ? 'You do not have permission to create work items.'
        : null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [draft, setDraft] = useState<UpdatePmWorkItemBody | null>(null);
  const [conflict, setConflict] = useState(false);
  const [description, setDescription] = useState<{ html: string; baseVersion: number } | null>(
    null,
  );
  const [childName, setChildName] = useState('');
  const [target, setTarget] = useState('');
  const [relationType, setRelationType] = useState<PmRelationType>('relates_to');
  const [comments, setComments] = useState<PmWorkItemComment[] | null>(null);
  const [commentsError, setCommentsError] = useState('');
  const [reloadComments, setReloadComments] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const session = getItemSession(project, item.id);
  const { files, relations } = useSyncExternalStore(session.subscribe, session.read, session.read);
  const changeFiles = useCallback(
    (change: SetStateAction<PmUploadedFile[]>) => {
      session.update({
        files: typeof change === 'function' ? change(session.read().files) : change,
      });
    },
    [session],
  );
  const metadataForm = useId();
  const fields = { ...item, ...draft };
  const dateError =
    fields.startDate && fields.targetDate && fields.startDate > fields.targetDate
      ? 'Target date must be on or after start date.'
      : '';
  const changeDraft = (patch: Omit<UpdatePmWorkItemBody, 'expectedVersion'>) =>
    setDraft((previous) => ({ expectedVersion: item.version, ...previous, ...patch }));
  const teamName = (id: string) =>
    team.find((person) => person.userId === id)?.displayName ?? `Staff member · ${id.slice(-8)}`;
  const key = (entry: PmWorkItemDto) => formatWorkItemKey(project.code, entry.sequenceId);
  const candidates = team.filter((person) => !item.assigneeUserIds.includes(person.userId));
  const relatedItems = allItems.filter(
    (other) => other.projectId === projectId && other.id !== item.id,
  );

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
      if (error instanceof PmClientError && error.status === 409) {
        setConflict(true);
        onConflict();
      }
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function assign(ids: string[]) {
    if (assignReason) return;
    void mutate(async () => {
      onItemChange(
        await assignWorkItem(projectId, item.id, {
          expectedVersion: item.version,
          assigneeUserIds: ids,
        }),
      );
    }, 'Assignees updated.');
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
                  onChange={(e) => changeDraft({ name: e.target.value })}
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
                        onClick={() => {
                          setDraft(null);
                          setDescription(null);
                          setConflict(false);
                        }}
                      >
                        Discard unsaved edits
                      </Button>
                      {(draft || description) && (
                        <Button
                          size="small"
                          variant="secondary"
                          onClick={() => {
                            if (draft) setDraft({ ...draft, expectedVersion: item.version });
                            if (description)
                              setDescription({ ...description, baseVersion: item.version });
                            setConflict(false);
                          }}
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
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!draft || conflict || !canEditProgress || dateError || !fields.name?.trim())
                    return;
                  const patch = canEditStructure
                    ? draft
                    : { stateId: fields.stateId, expectedVersion: draft.expectedVersion };
                  void mutate(async () => {
                    onItemChange(await updateWorkItem(projectId, item.id, patch));
                    setDraft(null);
                  }, 'Work item updated.');
                }}
              >
                <Field label="State">
                  {(control) => (
                    <Select
                      {...control}
                      options={states.map((s) => ({ value: s.id, label: s.name }))}
                      disabled={!canEditProgress || busy}
                      value={fields.stateId}
                      onChange={(e) => changeDraft({ stateId: e.target.value })}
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
                      onChange={(e) =>
                        changeDraft({
                          priority: PM_PRIORITIES.find((p) => p === e.target.value) ?? 'none',
                        })
                      }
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
                      onChange={(value) => changeDraft({ startDate: value || null })}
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
                      onChange={(value) => changeDraft({ targetDate: value || null })}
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
                      onChange={(e) => changeDraft({ estimateHours: e.target.value || null })}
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
                      onChange={(e) => changeDraft({ milestoneId: e.target.value || null })}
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
                      onChange={(e) => changeDraft({ cycleId: e.target.value || null })}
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
                    onChange={(value) => changeDraft({ labelIds: value })}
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
                  <>
                    <RichTextEditor
                      label="Description"
                      value={description?.html ?? item.descriptionHtml}
                      onChange={(html) =>
                        setDescription((previous) => ({
                          html,
                          baseVersion: previous?.baseVersion ?? item.version,
                        }))
                      }
                      disabled={busy}
                      maxChars={200000}
                    />
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={
                        busy ||
                        conflict ||
                        description === null ||
                        description.html === item.descriptionHtml
                      }
                      onClick={() => {
                        if (description !== null)
                          void mutate(async () => {
                            onItemChange(
                              await updateWorkItem(projectId, item.id, {
                                expectedVersion: description.baseVersion,
                                descriptionHtml: description.html,
                              }),
                            );
                            setDescription(null);
                          }, 'Description saved.');
                      }}
                    >
                      Save description
                    </Button>
                  </>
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
                <p>
                  Existing relations cannot be listed yet. Relations added here are saved
                  immediately and shown for this session.
                </p>
                {relations.map((relation) => (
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
                            session.update({
                              relations: session
                                .read()
                                .relations.filter((r) => r.id !== relation.id),
                            });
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
                      if (!target) return;
                      void mutate(async () => {
                        const relation = await setWorkItemRelation(projectId, item.id, {
                          relatedWorkItemId: target,
                          relationType,
                        });
                        session.update({
                          relations: [
                            ...session.read().relations.filter((r) => r.id !== relation.id),
                            relation,
                          ],
                        });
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
                    <Button variant="secondary" type="submit" disabled={busy || !target}>
                      Add relation
                    </Button>
                  </form>
                )}
              </section>
              <section className={styles.section}>
                <h3>Attachments</h3>
                <PmDocumentUpload
                  projectId={projectId}
                  ownerType="pm_work_item"
                  ownerId={item.id}
                  files={files}
                  onFilesChange={changeFiles}
                  disabled={!projectEditable || !capabilities.canUploadDocuments}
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
              <Drawer.Close asChild>
                <Button variant="secondary" disabled={busy}>
                  Close
                </Button>
              </Drawer.Close>
              {canEditProgress && (
                <Button
                  form={metadataForm}
                  type="submit"
                  disabled={
                    busy || Boolean(dateError) || !fields.name?.trim() || conflict || draft === null
                  }
                >
                  Save changes
                </Button>
              )}
            </footer>
          </PopoverContainerContext>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
