import type { LeaveBalanceDto, LeaveTypeDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { AdjustBalanceDialog } from '@/components/people/leave/adjust-balance-dialog';
import { daysText } from '@/components/people/labels/leave';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { Button, LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Select } from '@/components/ui/field';
import { Table, Td, Th } from '@/components/ui/table';
import { listEmployees } from '@/lib/api-employees';
import { listLeaveBalances, listLeaveTypes, listLeaveYears } from '@/lib/api-leave';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, grantScope, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

import { section } from '../../settings/section';
import { SectionError } from '../../settings/ui';
import { defaultYearId, idParam } from './year';

// Leave > Balances (P7 unit H11): every employee's balance per active leave type in one leave year. HR only: the tab's
// scope is `all` (names/people/ui.md:143), so a narrower leave.read grant gets a 404.

export const metadata: Metadata = { title: 'Leave · Business OS' };

interface Row {
  id: string;
  name: string;
  byType: Map<string, LeaveBalanceDto>;
}

/** One row per employee, in the order the API listed them. */
function rowsOf(balances: readonly LeaveBalanceDto[]): Row[] {
  const rows = new Map<string, Row>();
  for (const b of balances) {
    const row = rows.get(b.employee.id) ?? {
      id: b.employee.id,
      name: b.employee.displayName,
      byType: new Map<string, LeaveBalanceDto>(),
    };
    row.byType.set(b.leaveTypeId, b);
    rows.set(b.employee.id, row);
  }
  return [...rows.values()];
}

function BalancesTable({
  types,
  balances,
}: {
  types: readonly LeaveTypeDto[];
  balances: readonly LeaveBalanceDto[];
}) {
  return (
    <Table caption="Leave balances" stickyFirstColumn>
      <thead>
        <tr>
          <Th>Employee</Th>
          {types.map((t) => (
            <Th key={t.id} align="end">
              {t.name}
            </Th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rowsOf(balances).map((row) => (
          <tr key={row.id}>
            <Th scope="row">
              <Link href={`/leave/admin/${row.id}`}>{row.name}</Link>
            </Th>
            {types.map((t) => {
              const b = row.byType.get(t.id);
              return (
                <Td key={t.id} align="end">
                  {b ? daysText(b.balanceDays) : '—'}
                </Td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function LeaveAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/leave/admin');
  const grants = await getGrants(session);
  if (grantScope(grants, 'leave.read') !== 'all') notFound();
  const year = idParam((await searchParams).year);

  const [viewer, years, types, balances, people] = await Promise.all([
    loadPeopleViewer(session),
    section('view leave years', () => listLeaveYears(session)),
    section('view leave types', () => listLeaveTypes(session)),
    section('view leave balances', () =>
      listLeaveBalances(session, {
        ...(year === undefined ? {} : { leaveYearId: year }),
        limit: 500,
      }),
    ),
    section('view employees', () =>
      listEmployees(session, { status: ['onboarding', 'active'], limit: 200 }),
    ),
  ]);
  const yearList = years.ok ? years.data : [];
  const active = types.ok ? types.data.filter((t) => t.status === 'active') : [];
  const chosenYear = defaultYearId(yearList, year, kathmanduDateString(new Date()));

  const actions = (
    <>
      {hasGrant(grants, 'leave.balance.adjust') && active.length > 0 && yearList.length > 0 ? (
        <AdjustBalanceDialog
          employees={(people.ok ? people.data.items : []).map((e) => ({
            id: e.id,
            name: e.displayName,
            employeeNo: e.employeeNo ?? '',
            positionTitle: e.positionTitle,
          }))}
          types={active.map((t) => ({ id: t.id, name: t.name }))}
          years={yearList.map((y) => ({
            id: y.id,
            label: y.label,
            startDate: y.startDate,
            endDate: y.endDate,
          }))}
          defaultYearId={chosenYear}
        />
      ) : null}
      {hasGrant(grants, 'leave.config.manage') ? (
        <LinkButton href="/leave/admin/accrual-runs" variant="secondary">
          Run accrual
        </LinkButton>
      ) : null}
    </>
  );

  return (
    <PeopleHubLayout
      hub="leave"
      title="Leave"
      activeHref="/leave/admin"
      viewer={viewer}
      actions={actions}
    >
      {yearList.length > 0 ? (
        <form method="get" noValidate aria-label="Choose the leave year">
          <Field label="Leave year">
            {(control) => (
              <Select
                {...control}
                name="year"
                defaultValue={chosenYear}
                options={yearList.map((y) => ({ value: y.id, label: y.label }))}
              />
            )}
          </Field>
          <Button type="submit" variant="secondary">
            Show
          </Button>
        </form>
      ) : null}
      {!years.ok ? <SectionError message={years.message} /> : null}
      {!types.ok ? (
        <SectionError message={types.message} />
      ) : active.length === 0 ? (
        <EmptyState
          title="No active leave types"
          action={
            <LinkButton href="/settings/people/leave-types" variant="secondary">
              Open leave types
            </LinkButton>
          }
        >
          Activate a leave type in Settings &gt; People &gt; Leave types.
        </EmptyState>
      ) : !balances.ok ? (
        <SectionError message={balances.message} />
      ) : (
        <BalancesTable types={active} balances={balances.data.items} />
      )}
    </PeopleHubLayout>
  );
}
