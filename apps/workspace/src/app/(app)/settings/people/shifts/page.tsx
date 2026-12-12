import type { Metadata } from 'next';

import {
  AddShiftButton,
  EditShiftButton,
  RetireShiftButton,
} from '@/components/people/attendance/shift-form';
import { ShiftAssignments } from '@/components/people/attendance/shift-assignments';
import { SHIFT_STATUS_LABELS, formatMinutes } from '@/components/people/labels/attendance-shifts';
import { Badge } from '@/components/ui/badge';
import type { EmployeeOption } from '@/components/ui/employee-picker';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { listShiftAssignments, listShifts } from '@/lib/api-attendance-shifts';
import { listEmployees } from '@/lib/api-employees';

import { BackToSettings } from '../../_components/back-link';
import admin from '../../admin.module.css';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';

export const metadata: Metadata = { title: 'Shifts · Business OS' };

export default async function ShiftsSettingsPage(): Promise<React.JSX.Element> {
  const session = await requireSection('people.shifts');
  const [shifts, assignments, people] = await Promise.all([
    section('view shifts', () => listShifts(session)),
    section('view shift assignments', () => listShiftAssignments(session)),
    section('view employees', () =>
      listEmployees(session, { status: ['onboarding', 'active'], limit: 200 }),
    ),
  ]);
  const employeeOptions: EmployeeOption[] = people.ok
    ? people.data.items.map((e) => ({
        id: e.id,
        name: e.displayName,
        employeeNo: e.employeeNo ?? '',
        positionTitle: e.positionTitle,
      }))
    : [];
  const activeShifts = shifts.ok ? shifts.data.filter((s) => s.status === 'active') : [];

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Shifts"
        description="Working hours and who works them. Attendance reads each person's shift for each day."
        actions={<AddShiftButton />}
      />
      <Panel title="Shifts">
        {!shifts.ok ? (
          <SectionError message={shifts.message} />
        ) : shifts.data.length === 0 ? (
          <EmptyState title="No shifts yet" headingLevel={3}>
            Create the first shift. Until a person has a shift, attendance shows &quot;No
            shift&quot; for their days.
          </EmptyState>
        ) : (
          <Table caption="Shifts">
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Hours</Th>
                <Th>Break</Th>
                <Th>Grace in / out</Th>
                <Th>Full day</Th>
                <Th>Half day</Th>
                <Th>Overtime after</Th>
                <Th>Status</Th>
                <Th align="end">
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {shifts.data.map((s) => (
                <tr key={s.id}>
                  <Th scope="row">{s.name}</Th>
                  <Td>{`${s.startTime}–${s.endTime}${s.crossesMidnight ? ' (next day)' : ''}`}</Td>
                  <Td>{formatMinutes(s.breakMinutes)}</Td>
                  <Td>{`${s.graceInMinutes} / ${s.graceOutMinutes} min`}</Td>
                  <Td>{formatMinutes(s.fullDayMinutes)}</Td>
                  <Td>{formatMinutes(s.halfDayMinutes)}</Td>
                  <Td>
                    {s.overtimeAfterMinutes === null
                      ? 'None'
                      : formatMinutes(s.overtimeAfterMinutes)}
                  </Td>
                  <Td>
                    <Badge tone={s.status === 'active' ? 'success' : 'neutral'}>
                      {SHIFT_STATUS_LABELS[s.status]}
                    </Badge>
                  </Td>
                  <Td align="end">
                    <EditShiftButton shift={s} />
                    {s.status === 'active' ? <RetireShiftButton shift={s} /> : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
      <Panel title="Who works which shift">
        {!assignments.ok ? (
          <SectionError message={assignments.message} />
        ) : (
          <>
            {!people.ok ? <SectionError message={people.message} /> : null}
            <ShiftAssignments
              assignments={assignments.data}
              shifts={activeShifts}
              employees={employeeOptions}
            />
          </>
        )}
      </Panel>
    </Page>
  );
}
