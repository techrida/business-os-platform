import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { CorrectionActions } from '@/components/people/attendance/correction-actions';
import { CorrectionForm } from '@/components/people/attendance/correction-form';
import { kathmanduTimeText } from '@/components/people/attendance/correction-times';
import {
  ATTENDANCE_CORRECTION_KIND_LABELS,
  ATTENDANCE_CORRECTION_STATUS_LABELS,
  ATTENDANCE_CORRECTION_STATUS_TONES,
} from '@/components/people/labels/attendance-periods';
import { Badge } from '@/components/ui/badge';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList } from '@/components/ui/panel';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { ApiError } from '@/lib/api';
import { getAttendanceCorrection } from '@/lib/api-attendance-periods';
import { listEmployees } from '@/lib/api-employees';
import { requireStaffSession } from '@/lib/bff';
import { grantScope, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { loadRecordApproval } from '@/lib/record-approval.server';
import { kathmanduDateString } from '@bos/locale';

export const metadata: Metadata = { title: 'Attendance correction · Business OS' };

export default async function AttendanceCorrectionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await requireStaffSession(`/attendance/corrections/${id}`);
  const correction = await getAttendanceCorrection(session, id).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  });
  const viewer = await loadPeopleViewer(session);
  const canRequest = hasGrant(viewer.grants, 'attendance.correct');
  const today = kathmanduDateString(new Date());
  if (canRequest && (correction.status === 'draft' || correction.status === 'returned')) {
    const employees =
      grantScope(viewer.grants, 'attendance.correct') === 'all'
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
        <CorrectionForm
          correction={correction}
          employees={employees}
          defaultEmployeeId={correction.employeeId}
          defaultDate={correction.workDate}
          today={today}
          title={`Correction ${correction.number}`}
          backHref="/attendance/corrections"
        />
        <CorrectionActions correction={correction} canRequest={canRequest} />
      </>
    );
  }
  const approval = await loadRecordApproval(session, correction.approvalRequestId);
  const facts = [
    { key: 'employee', label: 'Employee', value: correction.employee.displayName },
    { key: 'day', label: 'Day', value: correction.workDate },
    { key: 'kind', label: 'Kind', value: ATTENDANCE_CORRECTION_KIND_LABELS[correction.kind] },
    { key: 'in', label: 'Check-in', value: kathmanduTimeText(correction.requestedIn) },
    { key: 'out', label: 'Check-out', value: kathmanduTimeText(correction.requestedOut) },
    { key: 'reason', label: 'Reason', value: correction.reason, wide: true },
    ...(correction.lockedPeriod
      ? [
          {
            key: 'locked',
            label: 'Locked period',
            value: 'Yes. Management approves it too, and payroll gets it as an adjustment.',
          },
        ]
      : []),
    {
      key: 'files',
      label: 'Files',
      value:
        correction.evidenceDocumentIds.length === 0 ? (
          'None'
        ) : (
          <>
            {correction.evidenceDocumentIds.map((documentId, index) => (
              <span key={documentId}>
                <Link
                  href={`/api/attendance/corrections/${correction.id}/evidence?documentId=${documentId}`}
                >
                  File {index + 1}
                </Link>
                {index + 1 < correction.evidenceDocumentIds.length ? ', ' : ''}
              </span>
            ))}
          </>
        ),
    },
  ];
  return (
    <Page>
      <Breadcrumb
        items={[
          { label: 'Attendance corrections', href: '/attendance/corrections' },
          { label: `Correction ${correction.number}` },
        ]}
      />
      <PageHeader
        title={`Correction ${correction.number}`}
        actions={<CorrectionActions correction={correction} canRequest={canRequest} />}
      />
      <div>
        <Badge tone={ATTENDANCE_CORRECTION_STATUS_TONES[correction.status]}>
          {ATTENDANCE_CORRECTION_STATUS_LABELS[correction.status]}
        </Badge>
      </div>
      <FactList facts={facts} />
      <RecordApprovalPanel
        approval={approval.approval}
        canDecide={approval.canDecide}
        idempotencyKey={randomUUID()}
        reloadHref={`/attendance/corrections/${correction.id}`}
      />
    </Page>
  );
}
