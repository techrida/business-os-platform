import { redirect } from 'next/navigation';
import { LeaveRequestForm } from '@/components/people/leave/leave-request-form';
import { listLeaveTypes } from '@/lib/api-leave';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, grantScope, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { kathmanduDateString } from '@bos/locale';
import { listEmployees } from '@/lib/api-employees';

export default async function NewLeaveRequestPage() {
  const session = await requireStaffSession('/leave/new');
  const [viewer, grants] = await Promise.all([loadPeopleViewer(session), getGrants(session)]);
  if (!hasGrant(grants, 'leave.request')) redirect('/leave');
  const types = (await listLeaveTypes(session))
    .filter((t) => t.status === 'active')
    .map((t) => ({ id: t.id, name: t.name, paid: t.paid }));
  const employees =
    grantScope(grants, 'leave.request') === 'all'
      ? (await listEmployees(session, { status: ['onboarding', 'active'], limit: 200 })).items.map(
          (e) => ({
            id: e.id,
            name: e.displayName,
            employeeNo: e.employeeNo ?? '',
            positionTitle: e.positionTitle,
          }),
        )
      : null;
  if (!types.length) return <p>No leave types yet. Ask HR to set up the leave types.</p>;
  if (viewer.employeeId === null && employees === null)
    return <p>HR has not created your employee record yet, so you cannot request leave.</p>;
  return (
    <LeaveRequestForm
      request={null}
      types={types}
      employees={employees}
      today={kathmanduDateString(new Date())}
      title="Request leave"
      backHref="/leave"
    />
  );
}
