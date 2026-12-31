import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { kathmanduDateString } from '@bos/locale';
import { ApiError } from '@/lib/api';
import { listInviteRequests } from '@/lib/api-admin';
import {
  getEmployee,
  getLineManager,
  listEmployeeBankAccounts,
  listEmployeeManagers,
  listEmployeePositions,
  listEmployees,
  listPositions,
} from '@/lib/api-employees';
import { listActiveStaff } from '@/lib/api-departments';
import { requireStaffSession } from '@/lib/bff';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { EMPLOYEE_TAB_PANELS } from '@/components/people/employee-tab-panels';
import type { EmployeeDto } from '@bos/contracts';
import { TabNav } from '@/components/ui/tab-nav';
import { Page, Breadcrumb } from '@/components/ui/page';
import { Panel, FactList } from '@/components/ui/panel';
import { LinkButton } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { SuccessNotice } from '@/components/p4/success-notice';
import { isGuid } from '@/components/p2/customers/format';
import { EmployeeHeader } from '../_components/employee-header';
import { EmploymentTab } from '../_components/employment-tab';
import { PersonalTab } from '../_components/personal-tab';
import { BankAndIdsTab } from '../_components/bank-and-ids-tab';
import { CommandButton } from '../_components/command-button';
import { employeeTabs, statusActions } from '../_lib/model';
import { moveStatusAction, unlinkLoginAction, updateEmployeeAction } from '../actions';
import { employeeOptionsOf } from '../_lib/model';
import {
  AssignManagerDialog,
  AssignPositionDialog,
  LinkUserDialog,
  RecordExitDialog,
  RehireDialog,
} from '../_components/people-dialogs';
import { EmployeeForm } from '../_components/employee-form';
import peopleStyles from '../_components/people.module.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Employee · Business OS' };

export default async function EmployeePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const query = await searchParams;
  const session = await requireStaffSession(`/people/${id}`);
  const viewer = await loadPeopleViewer(session);
  let employee: EmployeeDto;
  try {
    employee = await getEmployee(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Page>
        <Breadcrumb items={[{ label: 'Employees', href: '/people' }, { label: 'Employee' }]} />
        <Alert
          tone="error"
          title="Employee did not load"
          actions={<Link href={`/people/${id}`}>Try again</Link>}
        >
          Try again later.
        </Alert>
      </Page>
    );
  }
  const tabs = employeeTabs(employee, viewer, EMPLOYEE_TAB_PANELS);
  const tabParam = typeof query.tab === 'string' ? query.tab : 'overview';
  const known = [
    'overview',
    'employment',
    'personal',
    'bank-and-ids',
    'documents',
    'leave',
    'attendance',
    'performance',
  ];
  if (known.includes(tabParam) && !tabs.some((tab) => tab.id === tabParam)) notFound();
  const active = tabs.find((tab) => tab.id === tabParam)?.id ?? 'overview';
  const actions = statusActions(employee, viewer);
  const today = kathmanduDateString(new Date());
  const canResendInvite = viewer.grants.has('admin.users.invite');
  const [
    line,
    positions,
    managers,
    accounts,
    managerCandidates,
    positionChoices,
    logins,
    inviteRequests,
  ] = await Promise.all([
    getLineManager(session, id).catch(() => null),
    active === 'employment'
      ? listEmployeePositions(session, id).catch(() => [])
      : Promise.resolve([]),
    active === 'employment'
      ? listEmployeeManagers(session, id).catch(() => [])
      : Promise.resolve([]),
    active === 'bank-and-ids' && viewer.grants.has('employee.bank.read')
      ? listEmployeeBankAccounts(session, id).catch(() => null)
      : Promise.resolve(null),
    actions.includes('assign-manager')
      ? listEmployees(session, { status: ['active', 'onboarding'], limit: 200, offset: 0 })
          .then((page) => employeeOptionsOf(page.items, id))
          .catch(() => [])
      : Promise.resolve([]),
    actions.includes('assign-position')
      ? listPositions(session, { status: ['active'], limit: 200, offset: 0 })
          .then((page) =>
            page.items.map((position) => ({
              id: position.id,
              label: `${position.title} · ${position.departmentName}`,
            })),
          )
          .catch(() => [])
      : Promise.resolve([]),
    actions.includes('link-login')
      ? listActiveStaff(session)
          .then((staff) =>
            staff.map((person) => ({
              id: person.id,
              name: person.name,
              role: person.department?.name ?? null,
              group: person.department?.name ?? null,
              searchText: person.email ?? undefined,
            })),
          )
          .catch(() => [])
      : Promise.resolve([]),
    canResendInvite
      ? listInviteRequests(session, { employeeId: id })
          .then((page) => page.items)
          .catch(() => [])
      : Promise.resolve([]),
  ]);
  const pendingInvite =
    employee.pendingInviteRequestId ??
    inviteRequests.find((request) => request.status === 'pending_approval')?.id ??
    null;
  const accountState =
    pendingInvite !== null
      ? 'pending_approval'
      : employee.userId !== null && employee.userId !== undefined
        ? employee.loginActive === true
          ? 'active'
          : 'invited'
        : null;
  const edit = actions.includes('edit') && active === 'employment' && query.edit === '1';
  const actionButton = (name: string, label: string) =>
    actions.includes(name as never) ? (
      <CommandButton
        key={name}
        label={label}
        action={moveStatusAction}
        fields={{
          employeeId: id,
          move: name === 'activate' ? 'activate' : name === 'suspend' ? 'suspend' : 'resume',
          expectedVersion: String(employee.version ?? 1),
        }}
        {...(name === 'suspend'
          ? {
              reason: { label: 'Reason' },
              confirm: { title: 'Suspend', body: 'The employee will no longer be active.' },
            }
          : {})}
      />
    ) : null;
  const tab = active;
  return (
    <Page>
      <Breadcrumb
        items={[{ label: 'Employees', href: '/people' }, { label: employee.displayName }]}
      />
      <EmployeeHeader
        employee={employee}
        today={today}
        accountState={accountState}
        canResendInvite={canResendInvite}
        resendUserId={employee.userId ?? null}
      />
      <div className={peopleStyles.actions}>
        {actions.includes('edit') ? (
          <LinkButton href={`/people/${id}?tab=employment&edit=1`} variant="secondary">
            Edit
          </LinkButton>
        ) : null}
        {actionButton('activate', 'Activate')}
        {actionButton('suspend', 'Suspend')}
        {actionButton('resume', 'Resume')}
        {actions.includes('record-exit') ? (
          <RecordExitDialog employeeId={id} version={employee.version ?? 1} today={today} />
        ) : null}
        {actions.includes('assign-manager') ? (
          <AssignManagerDialog
            employeeId={id}
            candidates={managerCandidates}
            today={today}
            idempotencyKey={randomUUID()}
          />
        ) : null}
        {actions.includes('assign-position') ? (
          <AssignPositionDialog
            employeeId={id}
            positions={positionChoices}
            today={today}
            idempotencyKey={randomUUID()}
          />
        ) : null}
        {actions.includes('link-login') ? (
          <LinkUserDialog employeeId={id} version={employee.version ?? 1} logins={logins} />
        ) : null}
        {actions.includes('unlink-login') ? (
          <CommandButton
            label="Unlink login"
            action={unlinkLoginAction}
            fields={{ employeeId: id, expectedVersion: String(employee.version ?? 1) }}
            confirm={{
              title: 'Unlink login',
              body: 'The employee record will no longer be linked to this login.',
            }}
          />
        ) : null}
        {actions.includes('rehire') ? (
          <RehireDialog employeeId={id} today={today} idempotencyKey={randomUUID()} />
        ) : null}
      </div>
      {query.created === '1' ? (
        <SuccessNotice
          message={
            query.invite === 'pending'
              ? 'Employee added. The invitation is waiting for approval.'
              : query.invite === 'sent'
                ? 'Employee added. Invitation sent.'
                : 'Employee added.'
          }
        />
      ) : null}
      {query.saved === '1' ? <SuccessNotice message="Employee saved." /> : null}
      <TabNav
        label="Employee"
        items={tabs.map(({ href, label }) => ({ href, label }))}
        activeHref={tabs.find((entry) => entry.id === active)?.href ?? '/people'}
      />
      {active === 'overview' ? (
        <Panel title="Overview">
          <FactList
            facts={[
              { key: 'position', label: 'Position', value: employee.positionTitle ?? 'None' },
              { key: 'department', label: 'Department', value: employee.departmentName ?? 'None' },
              { key: 'manager', label: 'Manager', value: employee.manager?.displayName ?? 'None' },
              { key: 'line', label: 'Line manager', value: line?.manager?.displayName ?? 'None' },
            ]}
          />
        </Panel>
      ) : null}
      {active === 'employment' ? (
        <EmploymentTab
          employee={employee}
          positions={positions}
          managers={managers}
          canManage={viewer.grants.has('people.structure.manage')}
          editing={Boolean(edit)}
          editForm={
            <EmployeeForm
              mode="edit"
              action={updateEmployeeAction}
              idempotencyKey={randomUUID()}
              initial={{
                employeeNo: employee.employeeNo ?? '',
                legalName: employee.legalName,
                preferredName: employee.preferredName ?? '',
                workEmail: employee.workEmail ?? '',
                workPhone: employee.workPhone ?? '',
                employmentType: employee.employmentType ?? 'permanent',
                joinDate: employee.joinDate ?? '',
                probationEndDate: employee.probationEndDate ?? '',
              }}
              employeeId={id}
              version={employee.version ?? 1}
              logins={[]}
              cancelHref={`/people/${id}?tab=employment`}
            />
          }
        />
      ) : null}
      {active === 'personal' ? (
        <PersonalTab
          employee={employee}
          canEdit={viewer.grants.get('employee.personal.write') === 'all'}
        />
      ) : null}
      {active === 'bank-and-ids' ? (
        <BankAndIdsTab
          employeeId={id}
          identifiers={'identifiers' in employee ? (employee.identifiers ?? null) : null}
          accounts={accounts}
          canSetIds={viewer.grants.has('employee.write')}
          canWriteBank={viewer.grants.has('employee.bank.write')}
          idempotencyKey={randomUUID()}
        />
      ) : null}
      {active !== 'overview' &&
      active !== 'employment' &&
      active !== 'personal' &&
      active !== 'bank-and-ids'
        ? await EMPLOYEE_TAB_PANELS[tab]?.({ session, viewer, employeeId: id })
        : null}
    </Page>
  );
}
