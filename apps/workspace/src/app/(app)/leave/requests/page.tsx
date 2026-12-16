import { notFound } from 'next/navigation';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { LeaveRequestList } from '@/components/people/leave/leave-request-list';
import { requireStaffSession } from '@/lib/bff';
import { grantScope } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { listLeaveRequests } from '@/lib/api-leave';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { LEAVE_REQUEST_STATUS_LABELS } from '@/components/people/labels/leave';
import { LeaveRequestStatusSchema } from '@bos/contracts';

export default async function LeaveRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const session = await requireStaffSession('/leave/requests');
  const viewer = await loadPeopleViewer(session);
  if (grantScope(viewer.grants, 'leave.read') !== 'all') notFound();
  const { status } = await searchParams;
  const parsedStatus = status ? LeaveRequestStatusSchema.safeParse(status) : null;
  const selectedStatus = parsedStatus?.success ? parsedStatus.data : undefined;
  const result = await listLeaveRequests(session, {
    view: 'all',
    status: selectedStatus ? [selectedStatus] : undefined,
    limit: 200,
  });
  return (
    <PeopleHubLayout hub="leave" title="Leave" activeHref="/leave/requests" viewer={viewer}>
      <form method="get" noValidate>
        <Field label="Status">
          {(control) => (
            <Select
              {...control}
              name="status"
              defaultValue={selectedStatus ?? ''}
              options={[
                { value: '', label: 'All' },
                ...Object.entries(LEAVE_REQUEST_STATUS_LABELS).map(([value, label]) => ({
                  value,
                  label,
                })),
              ]}
            />
          )}
        </Field>
        <Button type="submit" variant="secondary">
          Show
        </Button>
      </form>
      <LeaveRequestList requests={result.items} showEmployee />
    </PeopleHubLayout>
  );
}
