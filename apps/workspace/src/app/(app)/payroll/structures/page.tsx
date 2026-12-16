import { randomUUID } from 'node:crypto';

import type { SalaryStructureDto } from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { listPayrollComponents } from '@/lib/api-payroll';
import { listSalaryStructures } from '@/lib/api-payroll-salaries';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { SetupTabs } from '../_components/setup-tabs';
import { salaryFailure } from '../_lib/salary-failure';
import { StructureManager } from './_components/structure-manager';

export const metadata: Metadata = { title: 'Salary structures · Business OS' };
export const dynamic = 'force-dynamic';

export default async function SalaryStructuresPage() {
  const session = await requireStaffSession('/payroll/structures');
  const can = await getPermissionCheck(session);
  const canRead = can('payroll.salary.read');
  const canWrite = canRead && can('payroll.salary.write');
  let structures: SalaryStructureDto[] = [];
  let components: { id: string; code: string; name: string }[] = [];
  let problem: ReturnType<typeof salaryFailure> | null = null;
  if (canRead) {
    try {
      structures = await listSalaryStructures(session);
      if (can('payroll.config.write') || can('payroll.run.read')) {
        components = (await listPayrollComponents(session)).map(({ id, code, name }) => ({
          id,
          code,
          name,
        }));
      }
    } catch (err) {
      problem = salaryFailure(err, 'load');
    }
  }
  return (
    <HubLayout
      entryId="people.payroll"
      title="Salary structures"
      activeHref="/payroll/components"
      can={can}
    >
      <SetupTabs active="structures" can={can} />
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include salaries." />
      ) : problem !== null ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title={problem.message}
        />
      ) : (
        <StructureManager
          structures={structures}
          components={components}
          canWrite={canWrite}
          idempotencyKey={randomUUID()}
        />
      )}
    </HubLayout>
  );
}
