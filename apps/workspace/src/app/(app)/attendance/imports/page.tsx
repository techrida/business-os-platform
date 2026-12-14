// The attendance imports list (P7 unit H17, section 9d): the upload panel for a viewer who may import, then
// every batch with its counts and status. Server Component; it reads the session, the viewer's grants and the
// two lists, and leaves the upload itself to the route and the preview.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { AttendanceAdminNav } from '@/components/people/attendance/admin-nav';
import { ImportUpload } from '@/components/people/attendance/import-upload';
import {
  ATTENDANCE_IMPORT_STATUS_LABELS,
  ATTENDANCE_IMPORT_STATUS_TONES,
} from '@/components/people/labels/attendance';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { listAttendanceDevices, listAttendanceImports } from '@/lib/api-attendance-imports';
import { requireStaffSession } from '@/lib/bff';
import { hasGrant } from '@/lib/grants';
import { when } from '@/lib/kernel-format';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { section } from '@/app/(app)/settings/section';
import { SectionError } from '@/app/(app)/settings/ui';

export const metadata: Metadata = { title: 'Attendance imports · Business OS' };
export const dynamic = 'force-dynamic';

export default async function AttendanceImportsPage(props: {
  searchParams: Promise<{ error?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/attendance/imports');
  const viewer = await loadPeopleViewer(session);
  const grants = viewer.grants;
  if (!hasGrant(grants, 'attendance.raw.read')) notFound();

  const query = await props.searchParams;
  const error = typeof query.error === 'string' ? query.error.slice(0, 300) : undefined;

  // Each list fails on its own: one inline notice, the rest of the page still renders.
  const [imports, devices] = await Promise.all([
    section('view attendance imports', () => listAttendanceImports(session, { limit: 50 })),
    section('view attendance devices', () => listAttendanceDevices(session)),
  ]);
  const canImport =
    hasGrant(grants, 'attendance.import') && hasGrant(grants, 'attendance.raw.read');

  return (
    <PeopleHubLayout
      hub="attendance"
      title="Attendance"
      activeHref="/attendance/admin"
      viewer={viewer}
    >
      <AttendanceAdminNav viewer={viewer} activeHref="/attendance/imports" />
      {canImport ? (
        <Panel title="Upload file">
          {devices.ok ? (
            <ImportUpload
              devices={devices.data.filter((device) => device.status === 'active')}
              error={error}
            />
          ) : (
            <SectionError message={devices.message} />
          )}
        </Panel>
      ) : null}
      <Panel title="Imports">
        {!imports.ok ? (
          <SectionError message={imports.message} />
        ) : imports.data.length === 0 ? (
          <EmptyState title="No imports yet" headingLevel={3}>
            Upload a file exported from an attendance device.
          </EmptyState>
        ) : (
          <Table caption="Imports">
            <thead>
              <tr>
                <Th>File</Th>
                <Th>Device</Th>
                <Th>Uploaded</Th>
                <Th align="end">New</Th>
                <Th align="end">Duplicate</Th>
                <Th align="end">Invalid</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {imports.data.map((batch) => (
                <tr key={batch.id}>
                  <Td>
                    <Link href={`/attendance/imports/${batch.id}`}>{batch.fileName ?? 'Push'}</Link>
                  </Td>
                  <Td>{batch.deviceName}</Td>
                  <Td>
                    <CellTitle title={when(batch.createdAt, 'date')} note={batch.importedByName} />
                  </Td>
                  <Td align="end">{batch.rowsNew}</Td>
                  <Td align="end">{batch.rowsDuplicate}</Td>
                  <Td align="end">{batch.rowsInvalid}</Td>
                  <Td>
                    <Badge tone={ATTENDANCE_IMPORT_STATUS_TONES[batch.status]}>
                      {ATTENDANCE_IMPORT_STATUS_LABELS[batch.status]}
                    </Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </PeopleHubLayout>
  );
}
