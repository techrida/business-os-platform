import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Breadcrumb, Page } from '@/components/ui/page';
import { listActiveStaff, listDepartments } from '@/lib/api-departments';
import { getNextEmployeeNumber } from '@/lib/api-employees';
import { getGrants, hasGrant } from '@/lib/grants';
import { requireStaffSession } from '@/lib/bff';
import { createEmployeeAction } from '../actions';
import { EmployeeForm } from '../_components/employee-form';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Add employee · Business OS' };
export default async function NewEmployeePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const session = await requireStaffSession('/people/new');
  const grants = await getGrants(session);
  if (!hasGrant(grants, 'employee.write')) notFound();
  const canInvite = hasGrant(grants, 'admin.users.invite');
  const [nextNumber, staff, departments] = await Promise.all([
    getNextEmployeeNumber(session).catch(() => null),
    listActiveStaff(session).catch(() => []),
    canInvite
      ? listDepartments(session, { status: ['active'] })
          .then((result) => result.items.map(({ id, name }) => ({ id, name })))
          .catch(() => [])
      : Promise.resolve([]),
  ]);
  const logins = staff.map((person) => ({
    id: person.id,
    name: person.name,
    role: person.department?.name ?? null,
    group: person.department?.name ?? null,
    searchText: person.email ?? undefined,
  }));
  const rawUserId = params.userId;
  const userId =
    typeof rawUserId === 'string' && z.uuid().safeParse(rawUserId).success ? rawUserId : '';
  return (
    <Page width="narrow">
      <Breadcrumb items={[{ label: 'Employees', href: '/people' }, { label: 'Add employee' }]} />
      <EmployeeForm
        mode="create"
        action={createEmployeeAction}
        idempotencyKey={randomUUID()}
        initial={{
          ...(userId ? { userId } : {}),
          ...(nextNumber ? { employeeNo: nextNumber.employeeNo } : {}),
        }}
        logins={logins}
        canInvite={canInvite}
        departments={departments}
        callerGrants={[...grants.entries()]}
        callerRoles={session.roles ?? []}
        cancelHref="/people"
      />
    </Page>
  );
}
