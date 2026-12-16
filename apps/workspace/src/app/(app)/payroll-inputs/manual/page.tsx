import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ManualInputForm } from '@/components/people/payroll-inputs/manual-input-form';
import { ManualInputList } from '@/components/people/payroll-inputs/manual-input-list';
import type { EmployeeOption } from '@/components/ui/employee-picker';
import { HubLayout } from '@/components/ui/hub-layout';
import { listEmployees } from '@/lib/api-employees';
import { listAttendancePeriodsForPayroll, listPayrollManualInputs } from '@/lib/api-payroll-inputs';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { getMeOrNull, getPermissionCheck } from '@/lib/live-permissions';

import { section } from '../../settings/section';
import { SectionError } from '../../settings/ui';

export const metadata: Metadata = { title: 'Manual payroll inputs · Business OS' };

export default async function ManualInputsPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/payroll-inputs');
  const grants = await getGrants(session);
  const can = await getPermissionCheck(session);
  if (!hasGrant(grants, 'payroll_input.read')) notFound();
  const canPrepare = hasGrant(grants, 'payroll_input.prepare');
  const canApprove = hasGrant(grants, 'payroll_input.manual.approve');
  const me = await getMeOrNull(session.accessToken);
  const inputs = await section('view manual inputs', () => listPayrollManualInputs(session, {}));
  let periods: { value: string; label: string }[] = [];
  let employees: EmployeeOption[] = [];
  let periodsError: string | null = null;
  let employeesError: string | null = null;
  if (canPrepare) {
    const [periodResult, employeeResult] = await Promise.all([
      section('view attendance periods', () => listAttendancePeriodsForPayroll(session)),
      section('view employees', () =>
        listEmployees(session, { status: ['active', 'suspended'], limit: 200 }),
      ),
    ]);
    if (periodResult.ok) {
      periods = periodResult.data
        .filter((period) => period.status === 'open')
        .map((period) => ({ value: period.id, label: period.label }));
    } else periodsError = periodResult.message;
    if (employeeResult.ok) {
      employees = employeeResult.data.items.map((employee) => ({
        id: employee.id,
        name: employee.displayName,
        employeeNo: employee.employeeNo ?? '',
        ...(employee.positionTitle === undefined ? {} : { positionTitle: employee.positionTitle }),
      }));
    } else employeesError = employeeResult.message;
  }
  return (
    <HubLayout
      entryId="people.payroll"
      title="Manual inputs"
      activeHref="/payroll-inputs"
      can={can}
      actions={canPrepare ? <ManualInputForm periods={periods} employees={employees} /> : undefined}
    >
      {periodsError !== null ? <SectionError message={periodsError} /> : null}
      {employeesError !== null ? <SectionError message={employeesError} /> : null}
      {inputs.ok ? (
        <ManualInputList
          inputs={inputs.data}
          canApprove={canApprove}
          canCancel={canPrepare}
          currentUserId={me?.id ?? null}
        />
      ) : (
        <SectionError message={inputs.message} />
      )}
    </HubLayout>
  );
}
