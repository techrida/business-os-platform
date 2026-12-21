import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Breadcrumb, Page } from '@/components/ui/page';
import { listActiveStaff } from '@/lib/api-departments';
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
  if (!hasGrant(await getGrants(session), 'employee.write')) notFound();
  const logins = (await listActiveStaff(session).catch(() => [])).map((staff) => ({
    id: staff.id,
    name: staff.name,
    role: staff.department?.name ?? null,
    group: staff.department?.name ?? null,
    searchText: staff.email ?? undefined,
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
        initial={userId ? { userId } : {}}
        logins={logins}
        cancelHref="/people"
      />
    </Page>
  );
}
