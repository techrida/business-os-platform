import { ErrorBodySchema, type AttendanceTodayDto } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { CheckInScreen } from '@/components/people/attendance/check-in-screen';
import { PhoneTaskLayout } from '@/components/ui/phone-task-layout';
import { EmptyState } from '@/components/ui/empty-state';
import { ApiError } from '@/lib/api';
import { getAttendanceToday } from '@/lib/api-attendance-checkins';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

export const metadata: Metadata = { title: 'Check in · Business OS' };
export const dynamic = 'force-dynamic';

export default async function CheckInPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/attendance/check-in');
  const grants = await getGrants(session);
  if (!hasGrant(grants, 'attendance.checkin')) notFound();

  let today: AttendanceTodayDto;
  try {
    today = await getAttendanceToday(session);
  } catch (error) {
    const parsed = error instanceof ApiError ? ErrorBodySchema.safeParse(error.body) : null;
    if (
      error instanceof ApiError &&
      error.status === 409 &&
      parsed?.success &&
      parsed.data.error.code === 'no_employee_record'
    ) {
      return (
        <PhoneTaskLayout title="Check in" backHref="/" primaryAction={null}>
          <EmptyState title="No employee record">
            There is no employee record for you in this company. Ask HR.
          </EmptyState>
        </PhoneTaskLayout>
      );
    }
    throw error;
  }

  if (!today.consent.enabled) {
    return (
      <PhoneTaskLayout title="Check in" backHref="/" primaryAction={null}>
        <EmptyState title="Web check-in is not set up">Ask HR to add the consent text.</EmptyState>
      </PhoneTaskLayout>
    );
  }

  return <CheckInScreen today={today} />;
}
