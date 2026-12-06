import { randomUUID } from 'node:crypto';

import {
  MemoTemplateSnapshotSchema,
  type ApprovalRequestDto,
  type InboxItemDto,
} from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';

import { QuotationApprovalSummary } from '@/components/p2/quotations/approval-summary';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { FilePreviewDialog } from '@/components/ui/file-preview-dialog';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import {
  StatusTimeline,
  type TimelineStep,
  type TimelineTone,
} from '@/components/ui/status-timeline';
import { failureOf, getApprovalRequest, getInbox } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { documentNumberText, snapshotEntries, when } from '@/lib/kernel-format';

import { CurrentRecord } from './current-record';
import { DecisionForm } from './decision-form';
import { MemoPaper } from '../../memos/memo-paper';
import styles from '../inbox.module.css';

export const metadata: Metadata = { title: 'Approval · Business OS' };
export const dynamic = 'force-dynamic';

const ACTION_LABEL: Record<string, string> = {
  submit: 'Submitted',
  approve: 'Approved',
  return: 'Returned for changes',
  reject: 'Rejected',
  escalate: 'Escalated after the deadline',
  remind: 'Reminder sent',
  block: 'Blocked: no approver available',
  reroute: 'Route recalculated',
};

type Step = ApprovalRequestDto['steps'][number];

/** Resolve step labels from the authorized request. */
function stepWho(step: Step, names: Map<string, string>): string {
  if (step.assigneeUserId)
    return names.get(step.assigneeUserId.toLowerCase()) ?? 'Approver name unavailable';
  if (step.kind === 'role' && step.roleKey) return `Anyone with the ${step.roleKey} role`;
  if (step.kind === 'group' && step.groupId)
    return step.groupName ?? 'Approval group name unavailable';
  if (step.kind === 'user' && step.userId)
    return names.get(step.userId.toLowerCase()) ?? 'Approver name unavailable';
  return `Step ${step.seq}`;
}

/** `: step 1 of 2, an eligible approver with the accountant role` for the one active step; nothing when it is not one step. */
function waitingOn(steps: readonly Step[], names: Map<string, string>): string {
  const active = steps.filter((step) => step.status === 'active');
  if (active.length !== 1) return '';
  const step = active[0]!;
  const who =
    !step.assigneeUserId && step.kind === 'role' && step.roleKey
      ? `an eligible approver with the ${step.roleKey} role`
      : stepWho(step, names);
  return `: step ${step.seq} of ${steps.length}, ${who}`;
}

const STEP_TONE: Record<string, TimelineTone> = {
  waiting: 'upcoming',
  active: 'current',
  approved: 'done',
  returned: 'warning',
  rejected: 'error',
  skipped: 'muted',
};

const STATUS = {
  pending: ['Pending', 'pending'],
  approved: ['Approved', 'success'],
  returned: ['Returned', 'warning'],
  rejected: ['Rejected', 'error'],
  blocked: ['Blocked', 'error'],
  cancelled: ['Cancelled', 'neutral'],
} as const;

const STEP_LABEL: Record<string, string> = {
  waiting: 'Waiting',
  active: 'Pending',
  approved: 'Approved',
  returned: 'Returned',
  rejected: 'Rejected',
  skipped: 'Skipped',
};

const FrozenAttachment = z.object({
  documentId: z.guid(),
  versionId: z.guid(),
  filename: z.string(),
  detectedMime: z.string().nullable(),
});

function memoAttachments(snapshot: unknown) {
  if (typeof snapshot !== 'object' || snapshot === null || !('attachments' in snapshot)) return [];
  if (!Array.isArray(snapshot.attachments)) return [];
  return snapshot.attachments.flatMap((raw: unknown) => {
    const file = FrozenAttachment.safeParse(raw);
    return file.success ? [file.data] : [];
  });
}

function titleOf(snapshot: unknown): string | null {
  if (snapshot !== null && typeof snapshot === 'object' && 'title' in snapshot) {
    const t = snapshot.title;
    if (typeof t === 'string' && t !== '') return t;
  }
  return null;
}

export default async function InboxDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const path = `/inbox/${encodeURIComponent(id)}`;
  const session = await requireStaffSession(path);
  const numberSystemsRead = getNumberSystems();

  // The inbox tells us whether this request is waiting on this person; the detail call alone
  // cannot (a requester can read their own request but not decide it).
  const [detail, inbox] = await Promise.allSettled([
    getApprovalRequest(session, id),
    getInbox(session),
  ]);

  if (detail.status === 'rejected') {
    const f = failureOf(detail.reason);
    if (f.status === 404) notFound();
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Inbox', href: '/inbox' }, { label: 'Approval' }]} />
        <Alert
          tone="error"
          role="alert"
          title={f.status === 403 ? 'You cannot open this request' : 'This request did not load'}
          actions={f.status !== 403 ? <a href={path}>Try again</a> : null}
        >
          {f.message}
        </Alert>
      </Page>
    );
  }

  const request = detail.value;
  const items: InboxItemDto[] | null = inbox.status === 'fulfilled' ? inbox.value : null;
  const inboxDenied = inbox.status === 'rejected' && failureOf(inbox.reason).status === 403;
  // `yes` when the inbox lists it, `no` when it does not (or the person has no approval rights),
  // `unknown` when the inbox itself failed: then the form shows and the API decides.
  const waitingOnMe: 'yes' | 'no' | 'unknown' =
    request.status !== 'pending'
      ? 'no'
      : items !== null
        ? items.some((i) => i.requestId === request.requestId)
          ? 'yes'
          : 'no'
        : inboxDenied
          ? 'no'
          : 'unknown';

  const title = titleOf(request.snapshot);
  const documentNumber = documentNumberText(request.documentNumber);
  // History's "Submitted" names whoever pressed submit; the requester (the document's owner) may differ.
  // The latest submit entry, when its actor is a person we can name (a system submit has no one to name).
  const submitAction = request.actions.findLast((a) => a.action === 'submit');
  const submitterUserId =
    submitAction !== undefined &&
    (request.people ?? []).some((person) => person.userId === submitAction.actorUserId)
      ? submitAction.actorUserId
      : request.requesterUserId;
  const snapshot = request.snapshot;
  const isMemo = request.documentType === 'test_memo';
  const attachments = isMemo ? memoAttachments(snapshot) : [];
  const memoTemplate = MemoTemplateSnapshotSchema.safeParse(
    isMemo && snapshot !== null && typeof snapshot === 'object' && 'template' in snapshot
      ? snapshot.template
      : null,
  );
  const memoBody =
    snapshot !== null &&
    typeof snapshot === 'object' &&
    'body' in snapshot &&
    typeof snapshot.body === 'string'
      ? snapshot.body
      : '';
  const selectedSigners = memoTemplate.success
    ? [...memoTemplate.data.recommenders, memoTemplate.data.approvedBy]
    : [];
  // Preserve the submitted memo's signer names if someone has since been renamed.
  const names = new Map(
    [
      ...(request.people ?? []),
      ...(memoTemplate.success ? [memoTemplate.data.preparedBy, ...selectedSigners] : []),
    ].map((person) => [person.userId.toLowerCase(), person.name]),
  );
  const person = (id: string) => (
    <span>{names.get(id.toLowerCase()) ?? 'Person name unavailable'}</span>
  );
  // The records the snapshot refers to by id (a vendor, an order), named by the API for this reader.
  const references = new Map(names);
  const numberSystems = await numberSystemsRead;
  for (const ref of request.references ?? []) references.set(ref.id.toLowerCase(), ref.name);
  const rows = snapshotEntries(snapshot, references, numberSystems).filter(
    (row) =>
      (!memoTemplate.success || (row.key !== 'template' && row.key !== 'body')) &&
      (!isMemo || row.key !== 'attachments'),
  );
  const [requestLabel, requestTone] = STATUS[request.status];

  const facts: Fact[] = rows.map((row) => ({
    key: row.key,
    label: row.label,
    value: row.block ? <pre className={styles.pre}>{row.value}</pre> : row.value,
    wide: row.block,
  }));

  const timeline: TimelineStep[] = request.steps.map((step) => ({
    key: step.seq,
    title: selectedSigners[step.seq - 1]?.name ?? stepWho(step, names),
    status: STEP_LABEL[step.status] ?? step.status,
    tone: STEP_TONE[step.status] ?? 'upcoming',
    detail: (
      <>
        {step.reason}
        {step.decidedBy ? (
          <>
            <br />
            Decided by {person(step.decidedBy)}
            {step.decidedOnBehalfOf ? <> for {person(step.decidedOnBehalfOf)}</> : null}
          </>
        ) : null}
      </>
    ),
  }));

  return (
    <Page className={styles.detail}>
      <Breadcrumb items={[{ label: 'Inbox', href: '/inbox' }, { label: documentNumber }]} />
      <PageHeader
        title={title ?? documentNumber}
        status={<Badge tone={requestTone}>{requestLabel}</Badge>}
        description={
          <>
            {title !== null ? `${documentNumber} · ` : ''}
            Submitted <time dateTime={request.submittedAt}>
              {when(request.submittedAt)}
            </time> by {person(submitterUserId)}
            {submitterUserId !== request.requesterUserId ? (
              <> for {person(request.requesterUserId)}</>
            ) : null}
          </>
        }
      />

      {request.blockReason ? (
        <Alert tone="warning" title="This request is blocked.">
          {request.blockReason}
        </Alert>
      ) : null}

      <Panel title="Approval route" className={styles.detailPanel}>
        <StatusTimeline label="Approval route steps" steps={timeline} />
      </Panel>

      <div className={styles.columns}>
        <Panel as="aside" title="Your decision" className={`${styles.detailPanel} ${styles.side}`}>
          {waitingOnMe === 'no' ? (
            <p className={styles.note}>
              {request.status === 'pending'
                ? `This request is waiting for a different approver${waitingOn(request.steps, names)}.`
                : 'This request has been decided.'}
            </p>
          ) : (
            <DecisionForm
              requestId={request.requestId}
              documentNumber={documentNumber}
              version={request.version}
              // One key per render of this page: a double click or a retry after a network
              // error sends the same key, so the decision is applied once.
              idempotencyKey={randomUUID()}
              reloadHref={path}
            />
          )}
        </Panel>
        <div className={styles.main}>
          <Panel
            title="Submitted details"
            className={styles.detailPanel}
            description="Snapshot taken when the request was submitted."
          >
            {request.documentType === 'quotation_version' ? (
              <QuotationApprovalSummary request={request} numberSystems={numberSystems} />
            ) : facts.length === 0 && !memoTemplate.success ? (
              <p className={styles.note}>The snapshot is empty.</p>
            ) : (
              <>
                {memoTemplate.success ? (
                  <MemoPaper
                    template={memoTemplate.data}
                    title={title ?? documentNumber}
                    body={memoBody}
                  />
                ) : null}
                {memoTemplate.success ? (
                  facts.length > 0 ? (
                    <Disclosure title="Details">
                      <FactList facts={facts} />
                    </Disclosure>
                  ) : null
                ) : (
                  <FactList facts={facts} />
                )}
              </>
            )}
          </Panel>

          {request.context !== undefined ? (
            <CurrentRecord context={request.context} numberSystems={numberSystems} />
          ) : null}

          {attachments.length > 0 ? (
            <Panel title="Attachments" className={styles.detailPanel}>
              <ul className={styles.frozenFiles}>
                {attachments.map((file) => {
                  const base = `/api/documents/${file.documentId}/versions/${file.versionId}`;
                  return (
                    <li key={file.versionId}>
                      <FilePreviewDialog
                        name={file.filename}
                        mimeType={file.detectedMime ?? 'application/octet-stream'}
                        previewUrl={`${base}/preview`}
                        downloadUrl={`${base}/download`}
                        trigger={<Button variant="secondary">{file.filename}</Button>}
                      />
                    </li>
                  );
                })}
              </ul>
            </Panel>
          ) : null}

          <Panel title="History" className={styles.detailPanel}>
            {request.actions.length === 0 ? (
              <p className={styles.note}>Nothing has happened yet.</p>
            ) : (
              <ol className={styles.history}>
                {request.actions.map((a, i) => (
                  <li key={`${a.createdAt}-${i}`} className={styles.event}>
                    <div className={styles.eventHead}>
                      <span className={styles.eventName}>{ACTION_LABEL[a.action] ?? a.action}</span>
                      <span className={styles.eventMeta}>
                        {person(a.actorUserId)}
                        {a.onBehalfOfUserId ? <> for {person(a.onBehalfOfUserId)}</> : null}
                      </span>
                      <time className={styles.eventMeta} dateTime={a.createdAt}>
                        {when(a.createdAt)}
                      </time>
                    </div>
                    {a.comment ? <p className={styles.comment}>{a.comment}</p> : null}
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>
      </div>
    </Page>
  );
}
