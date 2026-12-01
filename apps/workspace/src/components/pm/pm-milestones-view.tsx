'use client';

import Link from 'next/link';
import { useId, useRef, useState, type ComponentProps, type FormEvent } from 'react';
import { MILESTONE_STATUSES, PortalSharedDocumentKindSchema } from '@bos/contracts';
import { toast } from 'sonner';

import { downloadHref, previewHref } from '@/components/p2/crm/verification-file';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { FilePreviewDialog } from '@/components/ui/file-preview-dialog';
import { PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { TabNav } from '@/components/ui/tab-nav';
import { Tooltip } from '@/components/ui/tooltip';
import * as client from './pm-client';
import { PmDocumentUpload } from './pm-document-upload';
import type {
  MilestoneDto,
  PmBoardInitialData,
  PmSharedDocumentItem,
  PmUploadedFile,
} from './pm-types';
import { readonlyProjectReason } from './pm-view-model';
import styles from './pm-milestones-view.module.css';

type Props = Pick<
  PmBoardInitialData,
  | 'project'
  | 'capabilities'
  | 'milestones'
  | 'workItems'
  | 'billingSchedule'
  | 'sharedDocuments'
  | 'team'
  | 'portalComments'
> & {
  authorNames?: Record<string, string>;
};
type Kind = PmSharedDocumentItem['kind'];

function label(value: string) {
  if (value === 'uat') return 'UAT';
  if (value === 'uat_feedback') return 'UAT feedback';
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ');
}

function Action({
  reason,
  ...props
}: ComponentProps<typeof Button> & { reason?: string | null | undefined }) {
  const button = <Button {...props} disabled={!!reason || props.disabled} />;
  return reason ? (
    <Tooltip content={reason}>
      <span className={styles.mutedAction} tabIndex={0}>
        {button}
      </span>
    </Tooltip>
  ) : (
    button
  );
}

function reportError(error: unknown) {
  if (error instanceof client.PmClientError && error.reload) {
    toast.error(error.message, {
      action: { label: 'Reload', onClick: () => window.location.reload() },
    });
    return;
  }
  toast.error(error instanceof Error ? error.message : 'The request failed. Please try again.');
}

function MilestoneEditor({
  project,
  milestone,
  billingSchedule,
  milestones,
  onSave,
  onClose,
  blocked,
}: Pick<Props, 'project' | 'billingSchedule' | 'milestones'> & {
  milestone: MilestoneDto | null;
  onSave: (milestone: MilestoneDto) => void;
  onClose: () => void;
  blocked: boolean;
}) {
  const formId = useId();
  const nextRow = useRef(0);
  const [rows, setRows] = useState<number[]>([]);
  const [line, setLine] = useState('');
  const [visible, setVisible] = useState(milestone?.customerVisible ?? false);
  const [signOff, setSignOff] = useState(true);
  const [status, setStatus] = useState(milestone?.status ?? 'planned');
  const [saving, setSaving] = useState(false);
  const onlySignOff =
    milestone &&
    (milestone.requiresCustomerSignOff || milestone.salesOrderScheduleLineSeq !== null);
  const unlinkedScheduleLines = billingSchedule?.filter(
    (l) => !milestones.some((m) => m.salesOrderScheduleLineSeq === l.seq),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || blocked) return;
    const data = new FormData(event.currentTarget);
    const field = (name: string) => {
      const raw = data.get(name);
      return typeof raw === 'string' ? raw.trim() : '';
    };
    const common = {
      title: field('title'),
      description: field('description'),
      dueDate: field('dueDate') || null,
      customerVisible: visible,
    };
    if (!common.title || rows.some((id) => !field('title-' + id))) {
      toast.error('Enter a title for the milestone and each deliverable.');
      return;
    }
    setSaving(true);
    try {
      const saved = milestone
        ? await client.updateMilestone(project.id, milestone.id, {
            ...common,
            status,
            expectedVersion: milestone.version,
          })
        : await client.createMilestone(project.id, {
            ...common,
            requiresCustomerSignOff: !!line || signOff,
            salesOrderScheduleLineSeq: line ? Number(line) : null,
            deliverables: rows.map((id) => ({
              title: field('title-' + id),
              dueDate: field('due-' + id) || null,
            })),
          });
      onSave(saved);
      toast.success(milestone ? 'Milestone updated.' : 'Milestone created.');
      onClose();
    } catch (error) {
      reportError(error);
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      locked={saving}
      title={milestone ? 'Edit milestone' : 'New milestone'}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={saving || blocked}>
            {milestone ? 'Save changes' : 'Create milestone'}
          </Button>
        </>
      }
    >
      <form
        noValidate
        id={formId}
        className={styles.stack}
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <Field label="Title">
          {(control) => (
            <Input
              {...control}
              name="title"
              defaultValue={milestone?.title}
              maxLength={200}
              required
            />
          )}
        </Field>
        <Field label="Description" optional>
          {(control) => (
            <Textarea
              {...control}
              name="description"
              defaultValue={milestone?.description ?? ''}
              maxLength={5000}
            />
          )}
        </Field>
        <Field label="Due date" optional>
          {(control) => (
            <DatePicker {...control} name="dueDate" defaultValue={milestone?.dueDate ?? ''} />
          )}
        </Field>
        <label className={styles.row}>
          <Checkbox checked={visible} onCheckedChange={setVisible} />
          Customer visible
        </label>
        {milestone ? (
          <Field
            label="Status"
            hint={
              onlySignOff ? 'Only customer sign-off can mark this milestone accepted.' : undefined
            }
          >
            {(control) => (
              <Select
                {...control}
                value={status}
                onChange={(event) => {
                  const next = MILESTONE_STATUSES.find((s) => s === event.target.value);
                  if (next) setStatus(next);
                }}
              >
                {MILESTONE_STATUSES.filter((s) => !(onlySignOff && s === 'accepted')).map((s) => (
                  <option key={s} value={s}>
                    {label(s)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : (
          <>
            {project.salesOrderId && (
              <Field label="Billing schedule line" optional>
                {(control) =>
                  unlinkedScheduleLines ? (
                    <Select {...control} value={line} onChange={(e) => setLine(e.target.value)}>
                      <option value="">Non-billing</option>
                      {unlinkedScheduleLines.map((l) => (
                        <option key={l.seq} value={l.seq}>
                          Schedule line #{l.seq} · {l.label}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Input
                      {...control}
                      type="number"
                      min={1}
                      step={1}
                      value={line}
                      onChange={(e) => setLine(e.target.value)}
                    />
                  )
                }
              </Field>
            )}
            <label className={styles.row}>
              <Checkbox
                checked={!!line || signOff}
                disabled={!!line}
                onCheckedChange={setSignOff}
              />
              Requires customer sign-off
            </label>
            {line && <p>Linked billing lines require customer sign-off.</p>}
            <h3>Deliverables</h3>
            {rows.map((id, index) => (
              <fieldset className={styles.entry} key={id}>
                <legend>Deliverable {index + 1}</legend>
                <Field label="Deliverable title">
                  {(control) => (
                    <Input {...control} name={'title-' + id} maxLength={200} required />
                  )}
                </Field>
                <Field label="Deliverable due date" optional>
                  {(control) => <DatePicker {...control} name={'due-' + id} />}
                </Field>
                <Button
                  variant="ghost"
                  onClick={() => setRows((current) => current.filter((row) => row !== id))}
                >
                  Remove deliverable
                </Button>
              </fieldset>
            ))}
            <Button
              variant="secondary"
              onClick={() => {
                const id = nextRow.current++;
                setRows((current) => [...current, id]);
              }}
            >
              Add deliverable
            </Button>
          </>
        )}
      </form>
    </Dialog>
  );
}

function PublishFile({
  file,
  reason,
  onPublish,
}: {
  file: PmUploadedFile;
  reason: string | null;
  onPublish: (file: PmUploadedFile, kind: Kind) => Promise<void>;
}) {
  const [kind, setKind] = useState<Kind>('deliverable');
  const [publishing, setPublishing] = useState(false);
  const blocked =
    reason ??
    (file.status !== 'clean'
      ? 'Wait for virus scan to pass before publishing to the customer portal'
      : null);
  async function publish() {
    setPublishing(true);
    try {
      await onPublish(file, kind);
    } catch (error) {
      reportError(error);
    } finally {
      setPublishing(false);
    }
  }
  return (
    <div className={styles.row}>
      <Select
        aria-label={'Document kind for ' + file.filename}
        value={kind}
        disabled={!!reason || publishing}
        onChange={(e) => setKind(PortalSharedDocumentKindSchema.parse(e.target.value))}
      >
        {PortalSharedDocumentKindSchema.options.map((k) => (
          <option key={k} value={k}>
            {label(k)}
          </option>
        ))}
      </Select>
      <Action size="small" reason={blocked} disabled={publishing} onClick={() => void publish()}>
        Publish to Customer Portal
      </Action>
    </div>
  );
}

function SharedDocuments({
  project,
  sharedDocuments,
  capabilities,
  reason,
}: Pick<Props, 'project' | 'sharedDocuments' | 'capabilities'> & { reason: string | null }) {
  const [files, setFiles] = useState<PmUploadedFile[]>([]);
  const [published, setPublished] = useState(sharedDocuments);
  const [revoke, setRevoke] = useState<PmSharedDocumentItem | null>(null);
  const uploadReason =
    readonlyProjectReason(project.status) ??
    (!capabilities.canUploadDocuments ? 'Document upload permission is required.' : null);
  async function publish(file: PmUploadedFile, kind: Kind) {
    const share = await client.publishSharedDocument(project.id, {
      documentId: file.documentId,
      kind,
    });
    setPublished((current) => [
      ...current.filter((s) => s.documentId !== file.documentId),
      { ...share, file },
    ]);
    toast.success('Document published to the customer portal.');
  }
  return (
    <Panel title="Customer Portal shared documents">
      <div className={styles.stack}>
        <Tooltip content={uploadReason}>
          <div tabIndex={uploadReason ? 0 : undefined}>
            <PmDocumentUpload
              projectId={project.id}
              ownerType="project_shared_document"
              ownerId={project.id}
              disabled={!!uploadReason || !capabilities.projectEditable}
              files={files.filter(
                (file) => !published.some((doc) => doc.documentId === file.documentId),
              )}
              onFilesChange={setFiles}
              renderExtraActions={(file) => (
                <PublishFile file={file} reason={reason} onPublish={publish} />
              )}
            />
          </div>
        </Tooltip>
        {published.length === 0 && <p>No published documents.</p>}
        {published.map((doc) => (
          <div className={styles.entry} key={doc.documentId}>
            <div className={styles.row}>
              <strong>{doc.file?.filename ?? 'Document unavailable'}</strong>
              <Badge tone="success">Published</Badge>
              <Badge>{label(doc.kind)}</Badge>
            </div>
            <div className={styles.row}>
              {doc.file ? (
                <FilePreviewDialog
                  name={doc.file.filename}
                  mimeType={doc.file.mimeType}
                  previewUrl={previewHref(doc.file)}
                  downloadUrl={downloadHref(doc.file)}
                  trigger={
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={doc.file.status !== 'clean'}
                      aria-label={'Preview ' + doc.file.filename}
                    >
                      Preview
                    </Button>
                  }
                />
              ) : (
                <Action size="small" variant="secondary" reason="This file is unavailable.">
                  Preview
                </Action>
              )}
              <Action
                variant="secondary"
                size="small"
                reason={reason}
                onClick={() => setRevoke(doc)}
              >
                Revoke from Portal
              </Action>
            </div>
          </div>
        ))}
        {revoke && (
          <ConfirmDialog
            open
            onOpenChange={(open) => {
              if (!open) setRevoke(null);
            }}
            title="Revoke from Portal?"
            description={
              'Customers will lose access to ' + (revoke.file?.filename ?? 'this document') + '.'
            }
            confirmLabel="Revoke from portal"
            destructive
            onConfirm={async () => {
              if (reason) return false;
              try {
                await client.revokeSharedDocument(project.id, revoke.documentId);
                setPublished((current) =>
                  current.filter((doc) => doc.documentId !== revoke.documentId),
                );
                toast.success('Portal access revoked.');
              } catch (error) {
                reportError(error);
                return false;
              }
            }}
          />
        )}
      </div>
    </Panel>
  );
}

function PortalComments({
  project,
  team,
  capabilities,
  portalComments,
  authorNames,
}: Pick<Props, 'project' | 'team' | 'capabilities' | 'portalComments' | 'authorNames'>) {
  const [comments, setComments] = useState(portalComments);
  const [body, setBody] = useState('');
  const [posting, setPosting] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const reason = capabilities.projectEditable
    ? null
    : (readonlyProjectReason(project.status) ?? 'This project is read-only.');
  async function post(event: FormEvent) {
    event.preventDefault();
    if (reason || !body.trim() || posting) return;
    setPosting(true);
    try {
      const comment = await client.createPortalComment(project.id, { body: body.trim() });
      setComments((current) => [...current, comment]);
      setBody('');
      toast.success('Comment posted to the customer portal.');
    } catch (error) {
      reportError(error);
    } finally {
      setPosting(false);
    }
  }
  return (
    <Panel title="Customer Portal comments">
      <div className={styles.stack}>
        <Alert>Comments posted here are visible to the customer in the Customer Portal.</Alert>
        {comments.length === 0 && <p>No portal comments yet.</p>}
        {[...comments]
          .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
          .map((comment) => {
            const own =
              comment.authorKind === 'staff' && comment.authorUserId === capabilities.currentUserId;
            const memberName = team.find(
              (member) => member.userId === comment.authorUserId,
            )?.displayName;
            const name =
              authorNames?.[comment.authorUserId] ??
              (memberName && memberName !== comment.authorUserId.slice(0, 8)
                ? memberName
                : own
                  ? 'You'
                  : 'Name unavailable');
            return (
              <article className={styles.entry} key={comment.id}>
                <div className={styles.row}>
                  <strong>{name}</strong>
                  <Badge>{label(comment.authorKind)}</Badge>
                  <time dateTime={comment.createdAt}>
                    {new Intl.DateTimeFormat('en-GB', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: 'Asia/Kathmandu',
                    }).format(new Date(comment.createdAt))}
                  </time>
                  {own && (
                    <Action
                      size="small"
                      variant="ghost"
                      reason={reason}
                      onClick={() => setDeleting(comment.id)}
                    >
                      Delete comment
                    </Action>
                  )}
                </div>
                <p className={styles.body}>{comment.body}</p>
              </article>
            );
          })}
        <form
          noValidate
          className={styles.stack}
          onSubmit={(event) => {
            void post(event);
          }}
        >
          <Field label="Comment">
            {(control) => (
              <Textarea
                {...control}
                maxLength={10000}
                value={body}
                disabled={!!reason || posting}
                onChange={(e) => setBody(e.target.value)}
                required
              />
            )}
          </Field>
          <Action type="submit" reason={reason} disabled={!body.trim() || posting}>
            Post to portal
          </Action>
        </form>
        {deleting && (
          <ConfirmDialog
            open
            onOpenChange={(open) => {
              if (!open) setDeleting(null);
            }}
            destructive
            title="Delete portal comment?"
            description="This comment will be removed from the customer portal."
            confirmLabel="Delete comment"
            onConfirm={async () => {
              if (reason) return false;
              try {
                await client.deletePortalComment(project.id, deleting);
                setComments((current) => current.filter((c) => c.id !== deleting));
                toast.success('Comment deleted.');
              } catch (error) {
                reportError(error);
                return false;
              }
            }}
          />
        )}
      </div>
    </Panel>
  );
}

export function PmMilestonesView(props: Props) {
  const { project, capabilities, billingSchedule, workItems } = props;
  const [milestones, setMilestones] = useState(props.milestones);
  const [editor, setEditor] = useState<MilestoneDto | 'new' | null>(null);
  const readOnly = capabilities.projectEditable
    ? null
    : (readonlyProjectReason(project.status) ?? 'This project is read-only.');
  const reason =
    readOnly ??
    (!capabilities.canWriteMilestones ? 'Milestone write permission is required.' : null);
  const base = '/projects/' + project.id;
  return (
    <div className={styles.view}>
      <PageHeader
        title={project.code + ' · ' + project.name}
        status={<Badge>{label(project.status)}</Badge>}
        actions={
          <Action reason={reason} onClick={() => setEditor('new')}>
            + New milestone
          </Action>
        }
      />
      <TabNav
        label="Project navigation"
        activeHref={base + '/milestones'}
        items={['board', 'milestones', 'cycles'].map((path) => ({
          href: base + '/' + path,
          label: label(path),
        }))}
      />
      {readOnly && (
        <Alert role="alert" tone="warning">
          {readOnly}
        </Alert>
      )}
      <Panel title="Milestones & D15 billing schedule">
        {milestones.length === 0 && <EmptyState headingLevel={3} title="No milestones yet" />}
        {[...milestones]
          .sort((a, b) => a.seq - b.seq)
          .map((m) => {
            const done = m.deliverables.filter(
              (d) => d.status === 'accepted' || d.status === 'delivered',
            ).length;
            const count = workItems.filter((item) => item.milestoneId === m.id).length;
            const line = billingSchedule?.find((l) => l.seq === m.salesOrderScheduleLineSeq);
            const status = line ? label(line.status) : null;
            return (
              <article key={m.id} className={styles.entry}>
                <div className={styles.heading}>
                  <h3>{m.title}</h3>
                  <Action
                    reason={
                      reason ??
                      (m.status === 'accepted' ? 'Accepted milestones cannot be edited.' : null)
                    }
                    size="small"
                    variant="secondary"
                    onClick={() => setEditor(m)}
                  >
                    Edit milestone
                  </Action>
                </div>
                <div className={styles.row}>
                  <Badge tone={m.status === 'accepted' ? 'success' : 'neutral'}>
                    {label(m.status)}
                  </Badge>
                  <span>{m.dueDate ? 'Due ' + m.dueDate : 'No due date'}</span>
                  <Badge>{m.customerVisible ? 'Portal visible' : 'Internal only'}</Badge>
                  {m.requiresCustomerSignOff && <span>Requires sign-off</span>}
                </div>
                {m.description && <p className={styles.body}>{m.description}</p>}
                <div className={styles.row}>
                  {m.salesOrderScheduleLineSeq === null ? (
                    <Badge>Non-billing</Badge>
                  ) : (
                    <>
                      <strong>Schedule line #{m.salesOrderScheduleLineSeq}</strong>
                      {m.billableMarkedAt && <Badge tone="success">Billable</Badge>}
                      {status && !(m.billableMarkedAt && status === 'Billable') && (
                        <Badge>{status}</Badge>
                      )}
                      {!status && !m.billableMarkedAt && <span>Billing status unavailable</span>}
                      {line && (
                        <span>
                          {project.currency} {line.amount}
                        </span>
                      )}
                    </>
                  )}
                </div>
                <div className={styles.progress}>
                  <span>
                    {done} of {m.deliverables.length} deliverables
                  </span>
                  <progress
                    aria-label={m.title + ' deliverable progress'}
                    value={done}
                    max={m.deliverables.length || 1}
                  />
                </div>
                {m.deliverables.length > 0 && (
                  <ul className={styles.list}>
                    {m.deliverables.map((d) => (
                      <li key={d.id} className={styles.row}>
                        <strong>{d.title}</strong>
                        <span>{d.dueDate ? 'Due ' + d.dueDate : 'No due date'}</span>
                        <Badge>{label(d.status)}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
                <Link href={base + '/board?milestone=' + m.id}>
                  {count} work {count === 1 ? 'item' : 'items'}
                </Link>
              </article>
            );
          })}
      </Panel>
      <SharedDocuments {...props} reason={reason} />
      <PortalComments {...props} />
      {editor !== null && (
        <MilestoneEditor
          project={project}
          milestone={editor === 'new' ? null : editor}
          milestones={milestones}
          billingSchedule={billingSchedule}
          blocked={!!reason}
          onClose={() => setEditor(null)}
          onSave={(saved) =>
            setMilestones((current) => [...current.filter((m) => m.id !== saved.id), saved])
          }
        />
      )}
    </div>
  );
}
