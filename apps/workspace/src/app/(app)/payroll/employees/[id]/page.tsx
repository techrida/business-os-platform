import { randomUUID } from 'node:crypto';

import type {
  EmployeeSalaryHistoryDto,
  SalaryStructureDto,
} from '@bos/contracts';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { ApiError } from '@/lib/api';
import { listPayrollComponents } from '@/lib/api-payroll';
import {
  getEmployeeSalary,
  listSalaryStructures,
} from '@/lib/api-payroll-salaries';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval } from '@/lib/record-approval.server';

import { SetupTabs } from '../../_components/setup-tabs';
import { salaryFailure } from '../../_lib/salary-failure';
import { ChangeSalaryDialog } from './_components/change-salary-dialog';
import { SalaryHistory } from './_components/salary-history';

export const dynamic = 'force-dynamic';

export default async function EmployeeSalaryPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/payroll/employees/${id}`);
  const can = await getPermissionCheck(session);
  const canRead = can('payroll.salary.read');
  const canWrite = canRead && can('payroll.salary.write');
  let salary: EmployeeSalaryHistoryDto | null = null;
  let structures: SalaryStructureDto[] = [];
  let components: { id: string; code: string; name: string }[] = [];
  let problem: ReturnType<typeof salaryFailure> | null = null;
  let approval: Awaited<ReturnType<typeof loadRecordApproval>> | null = null;
  if (canRead) {
    try {
      salary = await getEmployeeSalary(session, id);
      structures = await listSalaryStructures(session);
      if (can('payroll.config.write') || can('payroll.run.read')) {
        components = (await listPayrollComponents(session)).map(({ id: cid, code, name }) => ({
          id: cid,
          code,
          name,
        }));
      }
      if (salary.pending?.approvalRequestId) {
        approval = await loadRecordApproval(session, salary.pending.approvalRequestId);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) notFound();
      problem = salaryFailure(err, 'load');
    }
  }
  return (
    <HubLayout
      entryId="people.payroll"
      title={salary?.employeeName ?? 'Salary'}
      activeHref="/payroll/components"
      can={can}
      actions={
        canWrite && salary !== null && salary.pending === null ? (
          <ChangeSalaryDialog
            employeeId={id}
            structures={structures}
            components={components}
            current={salary.current}
            idempotencyKey={randomUUID()}
          />
        ) : undefined
      }
    >
      <SetupTabs active="employees" can={can} />
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include salaries." />
      ) : problem !== null ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title={problem.message}
        />
      ) : salary !== null ? (
        <div style={{ display: 'grid', gap: 20 }}>
          <SalaryHistory salary={salary} components={components} />
          {approval !== null ? (
            <RecordApprovalPanel
              approval={approval.approval}
              canDecide={approval.canDecide}
              idempotencyKey={randomUUID()}
              reloadHref={`/payroll/employees/${id}`}
              title="Approval"
            />
          ) : null}
        </div>
      ) : null}
    </HubLayout>
  );
}
