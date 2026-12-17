import { p5Id } from '@bos/contracts';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { FilePreviewDialog } from '@/components/ui/file-preview-dialog';
import { PageHeader } from '@/components/ui/page';
import { StatusTimeline, type TimelineStep } from '@/components/ui/status-timeline';
import { previewHref, downloadHref } from '@/components/p2/crm/verification-file';
import { listQuotations } from '@/components/p2/quotations/api';
import { ApiError } from '@/lib/api';
import { getSalesOrder } from '@/lib/api-billing';
import { getChangeRequest } from '@/lib/api-cr-uat';
import { getApprovalRequest } from '@/lib/api-kernel';
import { getPmDocument, latestPmFile, listPortalComments } from '@/lib/api-pm';
import { getProject } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { money } from '@/lib/kernel-format';
import { projectAccess } from '../access';
import { AssessmentForm } from '../_components/assessment-form';
import { ApplyDialog, SubmitDialog, WithdrawDialog } from '../_components/request-dialogs';
import { dateLabel, RequestStatus } from '../_components/display';
import styles from '../_components/change-requests.module.css';

export const dynamic = 'force-dynamic';

const decisionLabels: Record<string, string> = {
  approve: 'Approved',
  reject: 'Rejected',
  return: 'Returned',
};

/** A document this reader may not open, or one that is gone, shows as unavailable instead of failing the page. */
function unlessHidden<T>(read: Promise<T>): Promise<T | null> {
  return read.catch((error: unknown) => {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  });
}

export default async function ChangeRequestPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; crId: string }>;
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const { id, crId } = await params;
  if (!p5Id.safeParse(id).success || !p5Id.safeParse(crId).success) notFound();
  const path = `/projects/${id}/change-requests`;
  const session = await requireStaffSession(`${path}/${crId}`);
  let loaded;
  try {
    const [project, request, comments] = await Promise.all([
      getProject(session, id),
      getChangeRequest(session, crId),
      listPortalComments(session, id),
    ]);
    if (request.projectId !== project.id) throw new ApiError(404, 'Change request not found.');
    const access = await projectAccess(session, project);
    const ids = [
      ...new Set([
        ...request.documentIds,
        ...(request.signedAddendumDocumentId ? [request.signedAddendumDocumentId] : []),
      ]),
    ];
    const [documents, approval, quotes, order, numberSystems] = await Promise.all([
      Promise.all(
        ids.map((documentId) =>
          unlessHidden(getPmDocument(session, documentId)).then((doc) =>
            doc ? latestPmFile(doc) : null,
          ),
        ),
      ),
      request.approvalRequestId
        ? getApprovalRequest(session, request.approvalRequestId).catch((error: unknown) => {
            if (error instanceof ApiError && error.status === 403) return null;
            throw error;
          })
        : null,
      access.canAssess &&
      access.canReadQuotation &&
      project.customerPartyId !== null &&
      ['submitted', 'assessing'].includes(request.status)
        ? listQuotations(session, { customerId: project.customerPartyId })
        : [],
      access.canApply &&
      access.canReadSalesOrder &&
      request.status === 'approved' &&
      request.pricing === 'priced' &&
      project.salesOrderId
        ? getSalesOrder(session, project.salesOrderId)
        : null,
      getNumberSystems(),
    ]);
    loaded = {
      project,
      request,
      comments: comments.items
        .filter((comment) => comment.authorKind === 'customer')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      documents,
      approval,
      quotes,
      access,
      order,
      numberSystems,
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Alert role="alert" tone="error">
        {error instanceof ApiError && error.status === 403
          ? 'You do not have access to change requests on this project.'
          : 'The change request could not be loaded. Refresh the page to try again.'}
      </Alert>
    );
  }
  const { project, request, documents, approval, quotes, access, comments, order, numberSystems } =
    loaded;
  const { budgetImpact, ...withoutBudget } = request;
  const { internalCostImpactNpr, marginImpactPct, ...publicRequest } = withoutBudget;
  const visibleRequest = {
    ...(access.canReadCost ? withoutBudget : publicRequest),
    ...(access.canReadBudget ? { budgetImpact } : {}),
  };
  const editable = access.canAssess && ['submitted', 'assessing'].includes(request.status);
  const canWithdraw =
    access.canSubmit &&
    ['submitted', 'assessing', 'pending_internal_approval', 'pending_customer_approval'].includes(
      request.status,
    );
  const canSubmit =
    access.canSubmit &&
    request.status === 'assessing' &&
    request.pricing !== null &&
    request.scopeImpact !== null;
  const taxOptions = [
    ...new Map(
      order?.lines.map((line) => [
        line.taxCodeId,
        { value: line.taxCodeId, label: 'Tax used for: ' + line.description },
      ]),
    ).values(),
  ];
  const canApply =
    access.canApply && request.status === 'approved' && request.customerDecision === 'approved';
  const { status } = await searchParams;
  const query = new URLSearchParams(
    (typeof status === 'string' ? [status] : (status ?? [])).map((s) => ['status', s]),
  ).toString();
  const people = new Map(approval?.people?.map((p) => [p.userId, p.name]));
  const steps: TimelineStep[] =
    approval?.steps.map((step) => ({
      key: step.seq,
      title:
        step.groupName ??
        step.roleKey?.replaceAll('_', ' ') ??
        (step.userId ? people.get(step.userId) : undefined) ??
        'Approver',
      status: step.status[0]!.toUpperCase() + step.status.slice(1),
      tone:
        step.status === 'approved'
          ? 'done'
          : step.status === 'active'
            ? 'current'
            : step.status === 'rejected' || step.status === 'returned'
              ? 'error'
              : 'upcoming',
      detail: step.decidedBy ? (people.get(step.decidedBy) ?? 'Approver') : undefined,
    })) ?? [];
  return (
    <div className={styles.stack}>
      <PageHeader
        headingLevel={2}
        floatingActions
        title={`${request.number}: ${request.title}`}
        status={<RequestStatus status={request.status} />}
        actions={
          <div className={styles.actions}>
            {canWithdraw && (
              <WithdrawDialog key={`withdraw-${request.version}`} request={visibleRequest} />
            )}
            {canSubmit && (
              <SubmitDialog key={`submit-${request.version}`} request={visibleRequest} />
            )}
            {canApply && (
              <ApplyDialog
                key={`apply-${request.version}`}
                request={visibleRequest}
                taxOptions={taxOptions}
              />
            )}
          </div>
        }
      />
      <Link href={path + (query ? '?' + query : '')}>← All change requests</Link>
      {editable ? (
        <AssessmentForm
          key={request.version}
          request={visibleRequest}
          canReadCost={access.canReadCost}
          canReadBudget={access.canReadBudget}
          quotations={quotes.map((quote) => ({ id: quote.id, label: quote.number }))}
        />
      ) : null}
      <section className={styles.panel}>
        <h3>Request details</h3>
        <dl className={styles.values}>
          <div>
            <dt>Origin</dt>
            <dd>{request.origin === 'portal' ? 'Customer' : 'Staff'}</dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>{dateLabel(request.createdAt)}</dd>
          </div>
          <div className={styles.wide}>
            <dt>Description</dt>
            <dd>{request.description}</dd>
          </div>
          <div className={styles.wide}>
            <dt>Reason</dt>
            <dd>{request.reason}</dd>
          </div>
        </dl>
        <h4>Attachments</h4>
        {documents.length ? (
          <div className={styles.actions}>
            {documents.map((file, index) =>
              file ? (
                <FilePreviewDialog
                  key={file.documentId}
                  name={file.filename}
                  mimeType={file.mimeType}
                  previewUrl={previewHref(file)}
                  downloadUrl={downloadHref(file)}
                  trigger={
                    <Button variant="secondary" disabled={file.status !== 'clean'}>
                      {file.filename}
                      {file.status !== 'clean' ? ' (unavailable)' : ''}
                    </Button>
                  }
                />
              ) : (
                <span key={index}>Attachment unavailable</span>
              ),
            )}
          </div>
        ) : (
          <p className={styles.muted}>No attachments.</p>
        )}
      </section>
      {!editable && (
        <section className={styles.panel}>
          <h3>Impact assessment</h3>
          <dl className={styles.values}>
            <div className={styles.wide}>
              <dt>Scope impact</dt>
              <dd>{request.scopeImpact ?? '—'}</dd>
            </div>
            <div>
              <dt>Effort (hours)</dt>
              <dd>{request.effortHours ?? '—'}</dd>
            </div>
            <div>
              <dt>Timeline impact (days)</dt>
              <dd>{request.timelineImpactDays ?? '—'}</dd>
            </div>
            {access.canReadBudget && (
              <div className={styles.wide}>
                <dt>Budget impact</dt>
                <dd>{budgetImpact ?? '—'}</dd>
              </div>
            )}
            <div>
              <dt>Pricing</dt>
              <dd>
                {request.pricing === 'priced'
                  ? 'Priced'
                  : request.pricing === 'non_priced'
                    ? 'Not priced'
                    : '—'}
              </dd>
            </div>
            {request.pricing === 'priced' && (
              <>
                <div>
                  <dt>Amount</dt>
                  <dd>
                    {request.amount && request.currency
                      ? money(request.amount, request.currency, numberSystems)
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt>NPR equivalent</dt>
                  <dd>
                    {request.nprEquivalent
                      ? money(request.nprEquivalent, 'NPR', numberSystems)
                      : '—'}
                  </dd>
                </div>
              </>
            )}
            {access.canReadCost && (
              <>
                <div>
                  <dt>Internal cost impact (NPR)</dt>
                  <dd>
                    {internalCostImpactNpr
                      ? money(internalCostImpactNpr, 'NPR', numberSystems)
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt>Margin impact (%)</dt>
                  <dd>{marginImpactPct ?? '—'}</dd>
                </div>
              </>
            )}
          </dl>
        </section>
      )}
      <section className={styles.panel}>
        <h3>Internal approval</h3>
        {approval ? (
          <>
            <StatusTimeline label="Internal approval steps" steps={steps} />
            <ul className={styles.comments}>
              {approval.actions
                .filter((a) => ['approve', 'reject', 'return'].includes(a.action))
                .map((a, index) => (
                  <li key={index}>
                    <strong>{people.get(a.actorUserId) ?? 'Approver'}</strong> ·{' '}
                    {decisionLabels[a.action]} · {dateLabel(a.createdAt)}
                    {a.comment && <p>{a.comment}</p>}
                  </li>
                ))}
            </ul>
          </>
        ) : (
          <p>
            {request.approvalRequestId
              ? 'Approval steps are not available to you. Current request status: '
              : 'Not yet submitted for approval.'}
            {request.approvalRequestId && <RequestStatus status={request.status} />}
          </p>
        )}
      </section>
      <section className={styles.panel}>
        <h3>Customer approval</h3>
        <StatusTimeline
          label="Customer approval"
          steps={[
            {
              key: 'customer',
              title: 'Customer decision',
              status:
                request.customerDecision === 'approved'
                  ? 'Approved'
                  : request.customerDecision === 'rejected'
                    ? 'Rejected'
                    : request.customerDecision === 'pending'
                      ? 'Pending'
                      : 'Not requested',
              tone:
                request.customerDecision === 'approved'
                  ? 'done'
                  : request.customerDecision === 'rejected'
                    ? 'error'
                    : request.customerDecision === 'pending'
                      ? 'current'
                      : 'upcoming',
              detail: request.customerDecidedAt ? dateLabel(request.customerDecidedAt) : undefined,
            },
          ]}
        />
      </section>
      {request.status === 'applied' && (
        <section className={styles.panel}>
          <h3>Applied changes</h3>
          <div className={styles.actions}>
            {access.canReadBudget && (
              <Link href={`/projects/${id}/budget`}>View budget revision</Link>
            )}
            {access.canReadSalesOrder && project.salesOrderId && (
              <Link href={`/sales-orders/${project.salesOrderId}`}>View sales order amendment</Link>
            )}
          </div>
        </section>
      )}
      <section className={styles.panel}>
        <h3>Customer comments on this project</h3>
        {comments.length ? (
          <ul className={styles.comments}>
            {comments.map((comment) => (
              <li key={comment.id}>
                <span className={styles.muted}>Customer · {dateLabel(comment.createdAt)}</span>
                <p>{comment.body}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>No customer comments yet.</p>
        )}
      </section>
    </div>
  );
}
