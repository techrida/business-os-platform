import type { AuditEventDto, RoutePlan } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Disclosure } from '@/components/ui/disclosure';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { StatusTimeline } from '@/components/ui/status-timeline';
import {
  failureOf,
  getApprovalRequest,
  getMemoDirectory,
  getMemo,
  getMemoRoute,
  listAudit,
  type MemoDetail,
} from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { money, when } from '@/lib/kernel-format';
import { auditEventLabel, toAttachmentView } from '@/lib/kernel-ui';
import { getPermissionCheck } from '@/lib/live-permissions';
import { memoDraftAccount } from '@/lib/memo-working-draft';

import styles from '../../kit.module.css';
import { updateMemoAction } from '../actions';
import { MemoForm } from '../memo-form';
import pageStyles from '../memo-pages.module.css';
import { MemoPreview } from '../memo-preview';
import { MemoReviewGate } from '../memo-review-gate';
import { MemoStatus } from '../memo-status';
import { approvalStages, submitBlockers } from './detail-model';
import { HistoricalAttachments } from './historical-attachments';
import { MemoFeedback } from './memo-feedback';
import { SubmitForm } from './submit-form';

export const metadata: Metadata = { title: 'Memo · Business OS' };
export const dynamic = 'force-dynamic';

type SearchParams = Promise<{
  saved?: string | string[];
  submitted?: string | string[];
}>;

const MEMO_CONTEXT = {
  draft: 'This memo is a draft.',
  submitted: 'This memo is waiting for approval. It can be edited if it is returned.',
  approved: 'This memo was approved.',
  returned: 'This memo was returned for changes.',
  rejected: 'This memo was rejected.',
};

function Timeline({ events }: { events: AuditEventDto[] }) {
  return (
    <ol className={styles.history}>
      {events.map((e) => (
        <li key={e.id} className={styles.event}>
          <div className={styles.eventHead}>
            <span className={styles.eventName}>{auditEventLabel(e.action)}</span>
            <span className={styles.eventMeta}>
              {e.actorKind === 'user' ? (e.actorDisplayName ?? 'Unnamed user') : e.actorKind}
            </span>
            <time className={styles.eventMeta} dateTime={e.occurredAt}>
              {when(e.occurredAt)}
            </time>
          </div>
        </li>
      ))}
    </ol>
  );
}

export default async function MemoPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: SearchParams;
}) {
  const { id } = await params;
  const path = `/memos/${encodeURIComponent(id)}`;
  const session = await requireStaffSession(path);
  const numberSystemsRead = getNumberSystems();
  const query = await searchParams;
  const saved = query.saved === '1';
  const submitted =
    query.submitted === 'pending' || query.submitted === 'blocked' ? query.submitted : null;

  let memo: MemoDetail;
  try {
    memo = await getMemo(session, id);
  } catch (err) {
    const f = failureOf(err);
    if (f.status === 404) notFound();
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Memos', href: '/memos' }, { label: 'Memo' }]} />
        <Alert
          tone="error"
          role="alert"
          title={f.status === 403 ? 'You cannot open this memo' : 'This memo did not load'}
          actions={f.status !== 403 ? <a href={path}>Try again</a> : null}
        >
          {f.message}
        </Alert>
      </Page>
    );
  }

  // Only a draft or a returned memo can change; the API enforces it, the page just matches.
  const editable = memo.canUpdate;
  const directory =
    editable && memo.template ? await getMemoDirectory(session).catch(() => undefined) : undefined;

  // With an editor that has its own live preview, the saved render and fact list would only repeat it.
  const showEditor = editable && (!memo.template || directory !== undefined);
  const showMemoPanel = !(showEditor && memo.template);

  // The API builds this route with the same people and the same separation-of-duties list as submit, so
  // it shows what submit will create: for an internal memo, the people the author selected, in order.
  // `GET /v1/audit` needs `audit.read`. Without it the page asks nothing (as the directory
  // lookup once did), so the API logs no 403 per view; a 403 from a grant revoked later still reads as hidden.
  const mayReadAudit = (await getPermissionCheck(session))('audit.read');
  const entityIds = mayReadAudit
    ? [memo.id, ...(memo.approval ? [memo.approval.requestId] : [])]
    : [];
  // The submitted route, for the stage tracker. It is the same read the inbox detail makes; a failure only
  // leaves the tracker out and the memo page unaffected.
  const requestRead = memo.approval
    ? getApprovalRequest(session, memo.approval.requestId).catch(() => null)
    : Promise.resolve(null);
  const [previewResult, ...auditResults] = await Promise.allSettled([
    editable ? getMemoRoute(session, memo.id) : Promise.resolve(null as RoutePlan | null),
    ...entityIds.map((entityId) => listAudit(session, { entityId, limit: 50 })),
  ]);

  const request = await requestRead;
  const stages = request
    ? approvalStages(
        request.steps,
        new Map(request.people?.map((p) => [p.userId, p.name]) ?? []),
        memo.template ? [...memo.template.recommenders, memo.template.approvedBy] : [],
      )
    : [];

  const plan = previewResult?.status === 'fulfilled' ? previewResult.value : null;
  const previewFailure =
    previewResult?.status === 'rejected' ? failureOf(previewResult.reason) : null;

  const auditOk = auditResults.filter(
    (r): r is PromiseFulfilledResult<AuditEventDto[]> => r.status === 'fulfilled',
  );
  const auditDenied =
    !mayReadAudit ||
    auditResults.some((r) => r.status === 'rejected' && failureOf(r.reason).status === 403);
  const auditFailed = auditResults.some(
    (r) => r.status === 'rejected' && failureOf(r.reason).status !== 403,
  );
  const events = auditOk
    .flatMap((r) => r.value)
    // Newest first; ids are bigint strings, so compare by time and break ties on length then text.
    .sort(
      (a, b) =>
        b.occurredAt.localeCompare(a.occurredAt) ||
        b.id.length - a.id.length ||
        b.id.localeCompare(a.id),
    );

  // Internal memos take no uploads. A memo from P1 may still carry files: shown read-only, never scanned here.
  const attachments = memo.attachments.map(toAttachmentView);
  // The amount columns hold NPR 0.00 for an internal memo. A nonzero value is a P1 test amount, shown as a record.
  const recordedAmount = Number(memo.amount) !== 0 || Number(memo.amountNpr) !== 0;
  const routePeople = memo.template
    ? [...memo.template.recommenders, memo.template.approvedBy]
    : [];
  const { missing, signerBlockers } = submitBlockers(
    attachments,
    Boolean(memo.template && plan?.blocked),
  );

  const numberSystems = await numberSystemsRead;
  const facts: Fact[] = [
    ...(recordedAmount
      ? [
          {
            key: 'amount',
            label: 'Recorded P1 test amount',
            value: (
              <>
                <span className={styles.amount}>
                  {money(memo.amount, memo.currency, numberSystems)}
                </span>
                {memo.currency !== 'NPR' ? (
                  <span className={styles.caption}>
                    {money(memo.amountNpr, 'NPR', numberSystems)} at {memo.fxRate} ({memo.fxSource},{' '}
                    {when(memo.fxDate, 'date')})
                  </span>
                ) : null}
                <span className={styles.caption}>
                  Kept from the Phase 1 test memo. Nothing routes on it.
                </span>
              </>
            ),
          },
        ]
      : []),
    // The memo preview already shows the body. A memo without a template has no preview, so it keeps the text here.
    ...(memo.template
      ? []
      : [
          {
            key: 'details',
            label: 'Details',
            wide: true,
            value:
              memo.body === '' ? (
                <span className={styles.note}>No details were written.</span>
              ) : (
                <span className={styles.comment}>{memo.body}</span>
              ),
          },
        ]),
  ];

  const editor = showEditor ? (
    <MemoForm
      // The approver rule of the memo's owner (F1-Q9), not of whoever is viewing.
      directory={
        directory && memo.approverRule
          ? { ...directory, approverRule: memo.approverRule }
          : directory
      }
      template={memo.template}
      action={updateMemoAction}
      memoId={memo.id}
      memoVersion={memo.version}
      draftAccount={memoDraftAccount(session)}
      initial={{
        title: memo.title,
        body: memo.body,
      }}
    />
  ) : null;

  return (
    <MemoReviewGate>
      <Page className={pageStyles.detail}>
        <Breadcrumb items={[{ label: 'Memos', href: '/memos' }, { label: memo.number }]} />
        <PageHeader
          title={memo.title}
          status={
            memo.approval?.status === 'blocked' ? (
              <Badge tone="error">Blocked</Badge>
            ) : (
              <MemoStatus status={memo.status} />
            )
          }
          description={
            <>
              {memo.number} · created <time dateTime={memo.createdAt}>{when(memo.createdAt)}</time>
            </>
          }
          actions={
            editable ? (
              <SubmitForm
                memoId={memo.id}
                version={memo.version}
                missing={missing}
                signerBlockers={signerBlockers}
              />
            ) : undefined
          }
        />

        {saved || submitted === 'pending' ? (
          <MemoFeedback notice={saved ? 'saved' : 'submitted'} />
        ) : null}
        {submitted === 'blocked' ? (
          <Alert tone="warning" role="status" title="Approval blocked">
            No approver is available for a step of the route. An administrator can update the route
            and reroute the memo.
          </Alert>
        ) : null}

        {stages.length > 0 ? (
          <section className={pageStyles.tracker}>
            <StatusTimeline label="Approval route steps" steps={stages} />
          </section>
        ) : null}

        {showEditor && memo.template ? editor : null}
        <div className={pageStyles.columns}>
          <div className={pageStyles.main}>
            {showMemoPanel ? (
              <Panel title="Memo" className={pageStyles.detailPanel}>
                {memo.template ? (
                  <MemoPreview
                    template={memo.template}
                    title={memo.title}
                    body={memo.body}
                    source={{ kind: 'saved', memoId: memo.id }}
                    noun="memo"
                  />
                ) : null}
                {memo.template ? (
                  facts.length > 0 ? (
                    <Disclosure title="Details">
                      <FactList facts={facts} />
                    </Disclosure>
                  ) : null
                ) : (
                  <FactList facts={facts} />
                )}
              </Panel>
            ) : null}

            {showEditor && !memo.template ? editor : null}

            {attachments.length > 0 ? (
              <Panel
                title="Attachments"
                description="Files attached in Phase 1. New files cannot be added to a memo."
                id="attachments"
                className={pageStyles.detailPanel}
              >
                <HistoricalAttachments files={attachments} />
              </Panel>
            ) : null}
          </div>

          <Panel
            title="Approval route"
            className={`${pageStyles.detailPanel} ${pageStyles.route}`}
            description={editable ? 'The route is recalculated when you submit.' : undefined}
            actions={
              memo.approval ? (
                <Link
                  href={`/inbox/${encodeURIComponent(memo.approval.requestId)}`}
                  className={styles.link}
                >
                  View the approval route and history
                </Link>
              ) : null
            }
          >
            {editable ? (
              <div className={styles.routeBody}>
                {plan ? (
                  <ol className={styles.steps}>
                    {plan.steps.map((s) => (
                      <li key={s.seq} className={styles.step}>
                        <span className={styles.stepNo} aria-hidden="true">
                          {s.seq}
                        </span>
                        <div className={styles.stepBody}>
                          <div className={styles.stepHead}>
                            <span className={styles.stepWho}>
                              <span className="sr-only">Step {s.seq}: </span>
                              {memo.template && routePeople[s.seq - 1]
                                ? routePeople[s.seq - 1]!.name
                                : s.kind === 'role' && s.roleKey
                                  ? `Anyone with the ${s.roleKey} role`
                                  : s.kind === 'group'
                                    ? 'An approval group'
                                    : 'A named person'}
                            </span>
                            {s.blocked ? <Badge tone="error">Blocked</Badge> : null}
                          </div>
                          <p className={styles.stepReason}>{s.reason}</p>
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <Alert tone="warning" role="status">
                    {previewFailure?.status === 403
                      ? 'You cannot preview the route with your roles. Submitting still works if you may submit.'
                      : 'The route preview did not load. You can still submit; the route is worked out then.'}
                  </Alert>
                )}
                {plan?.blocked ? (
                  <Alert
                    tone="warning"
                    title={`No one can approve step ${plan.steps.find((s) => s.blocked)?.seq ?? ''} yet.`}
                  >
                    {plan.blockReason ??
                      'Everyone eligible prepared this memo, so they cannot approve it.'}{' '}
                    {memo.template
                      ? 'Choose different people for the blocked step before submitting.'
                      : 'You can still submit; it will wait as blocked until an administrator fixes the route.'}
                  </Alert>
                ) : null}
              </div>
            ) : (
              <p className={styles.note}>
                {memo.approval?.status === 'blocked'
                  ? 'Approval is blocked. An administrator can update the approval route.'
                  : MEMO_CONTEXT[memo.status]}
              </p>
            )}
          </Panel>

          <Panel
            title="Audit timeline"
            description="Times are Kathmandu time."
            className={`${pageStyles.detailPanel} ${pageStyles.history}`}
          >
            {auditDenied && events.length === 0 ? (
              <p className={styles.note}>
                The audit trail is only open to roles with audit access, so it is hidden for you.
              </p>
            ) : auditFailed && events.length === 0 ? (
              <Alert tone="warning" role="status" actions={<a href={path}>Reload</a>}>
                The audit timeline did not load. The memo itself is unaffected.
              </Alert>
            ) : events.length === 0 ? (
              <p className={styles.note}>No events recorded yet.</p>
            ) : (
              <Timeline events={events} />
            )}
          </Panel>
        </div>
      </Page>
    </MemoReviewGate>
  );
}
