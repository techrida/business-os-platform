import type { Metadata } from 'next';

import { CorrectionList } from '@/components/people/attendance/correction-list';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { Button, LinkButton } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Field } from '@/components/ui/field';
import { listAttendanceCorrections } from '@/lib/api-attendance-periods';
import { requireStaffSession } from '@/lib/bff';
import { grantScope, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

import { section } from '@/app/(app)/settings/section';
import { SectionError } from '@/app/(app)/settings/ui';

export const metadata: Metadata = { title: 'Attendance corrections · Business OS' };
export const dynamic = 'force-dynamic';

const VIEW_LABELS: Readonly<Record<string, string>> = {
  mine: 'My corrections',
  team: 'My team',
  all: 'Everyone',
};

export default async function AttendanceCorrectionsPage(props: {
  searchParams: Promise<{ view?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/attendance/corrections');
  const viewer = await loadPeopleViewer(session);
  const readsAll = grantScope(viewer.grants, 'attendance.read') === 'all';
  const canRequest = hasGrant(viewer.grants, 'attendance.correct');
  const views: ('mine' | 'team' | 'all')[] = [
    'mine',
    ...(viewer.directReportCount > 0 ? (['team'] as const) : []),
    ...(readsAll ? (['all'] as const) : []),
  ];
  const params = await props.searchParams;
  const requested = params.view;
  const view: 'mine' | 'team' | 'all' =
    (requested === 'mine' || requested === 'team' || requested === 'all') &&
    views.includes(requested)
      ? requested
      : 'mine';
  const corrections = await section('view attendance corrections', () =>
    listAttendanceCorrections(session, { view, limit: 100 }),
  );
  return (
    <PeopleHubLayout
      hub="attendance"
      title="Attendance"
      activeHref="/attendance/corrections"
      viewer={viewer}
      actions={
        canRequest ? (
          <LinkButton href="/attendance/corrections/new">Request correction</LinkButton>
        ) : undefined
      }
    >
      {views.length > 1 ? (
        <form method="get" noValidate>
          <Field label="Show">
            {(control) => (
              <Select
                {...control}
                name="view"
                defaultValue={view}
                options={views.map((value) => ({
                  value,
                  label: VIEW_LABELS[value] ?? value,
                }))}
              />
            )}
          </Field>
          <Button type="submit" variant="secondary">
            Show
          </Button>
        </form>
      ) : null}
      {corrections.ok ? (
        <CorrectionList
          corrections={corrections.data.items}
          showEmployee={view !== 'mine'}
          emptyAction={
            canRequest && view === 'mine' ? (
              <LinkButton href="/attendance/corrections/new">Request correction</LinkButton>
            ) : undefined
          }
        />
      ) : (
        <SectionError message={corrections.message} />
      )}
    </PeopleHubLayout>
  );
}
