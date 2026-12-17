import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { BuildRegisterForm } from '@/components/people/payroll-inputs/build-register-form';
import { RegisterList } from '@/components/people/payroll-inputs/register-list';
import { LinkButton } from '@/components/ui/button';
import { HubLayout } from '@/components/ui/hub-layout';
import { listAttendancePeriodsForPayroll, listPayrollRegisters } from '@/lib/api-payroll-inputs';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { getPermissionCheck } from '@/lib/live-permissions';

import { section } from '../settings/section';
import { SectionError } from '../settings/ui';

export const metadata: Metadata = { title: 'Payroll · Business OS' };

export default async function PayrollInputsPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/payroll-inputs');
  const grants = await getGrants(session);
  const can = await getPermissionCheck(session);
  if (!hasGrant(grants, 'payroll_input.read')) notFound();
  const canPrepare = hasGrant(grants, 'payroll_input.prepare');
  const registers = await section('view payroll registers', () =>
    listPayrollRegisters(session, { limit: 50 }),
  );
  const periods = canPrepare
    ? await section('view attendance periods', () => listAttendancePeriodsForPayroll(session))
    : null;
  const livePeriods = new Set(
    registers.ok
      ? registers.data.items
          .filter((r) => r.status === 'draft' || r.status === 'locked')
          .map((r) => r.periodId)
      : [],
  );
  const buildable =
    periods?.ok === true
      ? periods.data
          .filter((p) => p.status === 'locked' && !livePeriods.has(p.id))
          .map((p) => ({ value: p.id, label: p.label }))
      : [];
  return (
    <HubLayout
      entryId="people.payroll"
      title="Payroll"
      activeHref="/payroll-inputs"
      can={can}
      actions={
        <>
          {canPrepare ? <BuildRegisterForm periods={buildable} /> : null}{' '}
          <LinkButton href="/payroll-inputs/manual" variant="secondary">
            Manual inputs
          </LinkButton>
        </>
      }
    >
      {periods !== null && !periods.ok ? <SectionError message={periods.message} /> : null}
      {registers.ok ? (
        <RegisterList registers={registers.data.items} />
      ) : (
        <SectionError message={registers.message} />
      )}
    </HubLayout>
  );
}
