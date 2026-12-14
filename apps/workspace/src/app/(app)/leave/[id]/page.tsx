import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { getLeaveRequest, listLeaveTypes } from '@/lib/api-leave';
import { listEmployees } from '@/lib/api-employees';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, grantScope, hasGrant } from '@/lib/grants';
import { loadRecordApproval } from '@/lib/record-approval.server';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { Badge } from '@/components/ui/badge';
import { FactList } from '@/components/ui/panel';
import { Page, PageHeader } from '@/components/ui/page';
import { LeaveRequestActions } from '@/components/people/leave/leave-request-actions';
import {
  LEAVE_REQUEST_STATUS_LABELS,
  bsMonthLabel,
  daysText,
} from '@/components/people/labels/leave';
import { kathmanduDateString } from '@bos/locale';
import Link from 'next/link';
import { LeaveRequestForm } from '@/components/people/leave/leave-request-form';

export const metadata: Metadata = { title: 'Leave request · Business OS' };
const partText = (part: 'full' | 'first_half' | 'second_half') =>
  part === 'first_half' ? ' · First half' : part === 'second_half' ? ' · Second half' : '';
export default async function LeaveRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/leave/${id}`);
  const request = await getLeaveRequest(session, id).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  });
  const grants = await getGrants(session);
  const today = kathmanduDateString(new Date());
  const approval = await loadRecordApproval(session, request.approvalRequestId);
  const canRequest = hasGrant(grants, 'leave.request');
  if (canRequest && (request.status === 'draft' || request.status === 'returned')) {
    const types = (await listLeaveTypes(session))
      .filter((type) => type.status === 'active')
      .map((type) => ({ id: type.id, name: type.name, paid: type.paid }));
    const employees =
      grantScope(grants, 'leave.request') === 'all'
        ? (
            await listEmployees(session, { status: ['onboarding', 'active'], limit: 200 })
          ).items.map((employee) => ({
            id: employee.id,
            name: employee.displayName,
            employeeNo: employee.employeeNo ?? '',
            positionTitle: employee.positionTitle,
          }))
        : null;
    return (
      <>
        <LeaveRequestForm
          request={request}
          types={types}
          employees={employees}
          today={today}
          title={`Leave request ${request.number}`}
          backHref="/leave"
        />
        <LeaveRequestActions
          request={request}
          today={today}
          canRequest
          canDecideCancel={false}
          canMarkPaper={false}
        />
      </>
    );
  }
  const facts = [
    { key: 'employee', label: 'Employee', value: request.employee.displayName },
    ...(request.leaveTypeName
      ? [{ key: 'type', label: 'Type', value: request.leaveTypeName }]
      : []),
    {
      key: 'from',
      label: 'From',
      value: `${request.startDate} (${bsMonthLabel(request.startDate)})${partText(request.startPart)}`,
    },
    {
      key: 'to',
      label: 'To',
      value: `${request.endDate} (${bsMonthLabel(request.endDate)})${partText(request.endPart)}`,
    },
    { key: 'days', label: 'Days', value: daysText(request.daysCounted) },
    ...(request.reason
      ? [{ key: 'reason', label: 'Reason', value: request.reason, wide: true }]
      : []),
    ...(request.evidenceRequired
      ? [
          {
            key: 'paper',
            label: 'Paper',
            value: request.evidenceSeenAt ? (
              'Paper seen'
            ) : request.evidenceDocumentIds?.length ? (
              <>
                Files attached:{' '}
                {request.evidenceDocumentIds.map((doc, i) => (
                  <span key={doc}>
                    <Link href={`/api/leave/requests/${id}/evidence?documentId=${doc}`}>
                      File {i + 1}
                    </Link>
                    {i + 1 < request.evidenceDocumentIds!.length ? ', ' : ''}
                  </span>
                ))}
              </>
            ) : (
              'Not yet'
            ),
          },
        ]
      : []),
    ...(request.cancelReason
      ? [{ key: 'cancel', label: 'Cancellation reason', value: request.cancelReason }]
      : []),
  ];
  return (
    <Page>
      <PageHeader
        title={`Leave request ${request.number}`}
        status={<Badge>{LEAVE_REQUEST_STATUS_LABELS[request.status]}</Badge>}
        actions={
          <LeaveRequestActions
            request={request}
            today={today}
            canRequest={canRequest}
            canDecideCancel={hasGrant(grants, 'leave.balance.adjust')}
            canMarkPaper={grantScope(grants, 'leave.sensitive.read') === 'all'}
          />
        }
      />
      <FactList facts={facts} />
      <RecordApprovalPanel
        approval={approval.approval}
        canDecide={approval.canDecide}
        idempotencyKey={randomUUID()}
        reloadHref={`/leave/${request.id}`}
      />
    </Page>
  );
}
