// One attendance import (P7 unit H17, section 9e): the preview of the file and, once committed, its error
// queue. Server Component; the decisions themselves are the Server Actions of section 9f.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { AttendanceAdminNav } from '@/components/people/attendance/admin-nav';
import { ImportErrorQueue } from '@/components/people/attendance/import-error-queue';
import { ImportPreview } from '@/components/people/attendance/import-preview';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { Panel } from '@/components/ui/panel';
import { ApiError } from '@/lib/api';
import { getAttendanceImport, listAttendanceImportErrors } from '@/lib/api-attendance-imports';
import { requireStaffSession } from '@/lib/bff';
import { hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { getSession } from '@/lib/session';
import { isUuid } from '@/app/api/pm/_shared';
import { section } from '@/app/(app)/settings/section';
import { SectionError } from '@/app/(app)/settings/ui';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  if (!isUuid(id)) return { title: 'Import · Business OS' };
  const session = await getSession();
  // A metadata read never redirects: the page decides who may see it and sends a signed-out caller to sign in.
  if (session === null || session.orgKind !== 'staff') return { title: 'Import · Business OS' };
  try {
    const batch = await getAttendanceImport(session, id);
    return { title: `Import ${batch.fileName ?? 'push'} · Business OS` };
  } catch {
    return { title: 'Import · Business OS' };
  }
}

export default async function AttendanceImportPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await props.params;
  const session = await requireStaffSession(`/attendance/imports/${id}`);
  const viewer = await loadPeopleViewer(session);
  const grants = viewer.grants;
  if (!hasGrant(grants, 'attendance.raw.read')) notFound();
  if (!isUuid(id)) notFound();

  let batch;
  try {
    batch = await getAttendanceImport(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const query = await props.searchParams;
  const error = typeof query.error === 'string' ? query.error.slice(0, 300) : undefined;
  const errors = await section('view import errors', () => listAttendanceImportErrors(session, id));
  const canImport =
    hasGrant(grants, 'attendance.import') && hasGrant(grants, 'attendance.raw.read');

  return (
    <PeopleHubLayout
      hub="attendance"
      title={`Import ${batch.fileName ?? 'push'}`}
      activeHref="/attendance/admin"
      viewer={viewer}
    >
      <AttendanceAdminNav viewer={viewer} activeHref="/attendance/imports" />
      <ImportPreview batch={batch} canImport={canImport} error={error} />
      {batch.status === 'committed' ? (
        <Panel title="Error queue">
          {errors.ok ? (
            <ImportErrorQueue errors={errors.data} canImport={canImport} />
          ) : (
            <SectionError message={errors.message} />
          )}
        </Panel>
      ) : null}
    </PeopleHubLayout>
  );
}
