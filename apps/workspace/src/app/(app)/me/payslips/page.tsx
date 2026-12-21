import type { MyPayslipDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { failureOf } from '@/lib/api-kernel';
import { listMyPayslips } from '@/lib/api-payslips';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { MyPayslipList } from './_components/my-payslip-list';

export const metadata: Metadata = { title: 'My payslips · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/me/payslips';

export default async function MyPayslipsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const params = await searchParams;
  const requestedPage = Math.max(1, Number(params.page ?? '1') || 1);
  let rows: MyPayslipDto[] = [];
  let problem: string | null = null;

  if (can('payroll.payslip.read')) {
    try {
      const result = await listMyPayslips(session, {
        limit: 25,
        offset: (requestedPage - 1) * 25,
      });
      rows = result.rows;
    } catch (err) {
      problem = failureOf(err).message;
    }
  }

  return (
    <HubLayout entryId="people.my-record" title="My payslips" activeHref={PATH} can={can}>
      {!can('payroll.payslip.read') ? (
        <Alert tone="info" role="alert" title="Your roles do not include payslips." />
      ) : problem !== null ? (
        <Alert
          tone="error"
          role="alert"
          title={problem}
          actions={<Link href={PATH}>Reload</Link>}
        />
      ) : rows.length === 0 ? (
        <EmptyState title="No payslips yet." />
      ) : (
        <MyPayslipList rows={rows} />
      )}
    </HubLayout>
  );
}
