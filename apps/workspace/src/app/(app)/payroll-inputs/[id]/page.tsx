import { PAYROLL_REGISTER_STATUS_LABEL } from '@/components/people/labels/payroll-inputs';
import { RegisterActions } from '@/components/people/payroll-inputs/register-actions';
import { RegisterExceptions } from '@/components/people/payroll-inputs/register-exceptions';
import { RegisterLines } from '@/components/people/payroll-inputs/register-lines';
import { HubLayout } from '@/components/ui/hub-layout';
import { peopleId } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ApiError } from '@/lib/api';
import { getPayrollRegister } from '@/lib/api-payroll-inputs';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { getPermissionCheck } from '@/lib/live-permissions';

import { section } from '../../settings/section';
import { SectionError } from '../../settings/ui';

export const metadata: Metadata = { title: 'Payroll inputs · Business OS' };

export default async function PayrollRegisterPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  const session = await requireStaffSession(`/payroll-inputs/${id}`);
  const grants = await getGrants(session);
  const can = await getPermissionCheck(session);
  if (!hasGrant(grants, 'payroll_input.read')) notFound();
  if (!peopleId.safeParse(id).success) notFound();
  const register = await section('view this payroll register', async () => {
    try {
      return await getPayrollRegister(session, id);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) notFound();
      throw error;
    }
  });
  if (!register.ok) {
    return (
      <HubLayout entryId="people.payroll" title="Payroll" activeHref="/payroll-inputs" can={can}>
        <SectionError message={register.message} />
      </HubLayout>
    );
  }
  const r = register.data;
  const canPrepare = hasGrant(grants, 'payroll_input.prepare');
  const title = `Payroll inputs: ${r.periodLabel}, version ${r.versionNo}`;
  return (
    <HubLayout
      entryId="people.payroll"
      title={title}
      activeHref="/payroll-inputs"
      can={can}
      actions={
        <RegisterActions
          register={r}
          canPrepare={canPrepare}
          canLock={hasGrant(grants, 'payroll_input.lock')}
          canReopenPeriod={hasGrant(grants, 'attendance.period.lock')}
        />
      }
    >
      <p>
        <span>Status: {PAYROLL_REGISTER_STATUS_LABEL[r.status]}</span>{' '}
        <span>Built by {r.builtByName}</span>
        {r.lockedByName !== null ? <span> · Locked by {r.lockedByName}</span> : null}
        {r.consumed ? <span> · Used by payroll</span> : null}
        {r.status === 'superseded' && r.reopenReason !== null ? (
          <span> · Replaced: {r.reopenReason}</span>
        ) : null}
      </p>
      <RegisterExceptions exceptions={r.exceptions} canWaive={canPrepare && r.status === 'draft'} />
      <RegisterLines lines={r.lines} />
    </HubLayout>
  );
}
