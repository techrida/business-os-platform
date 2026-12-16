import {
  PAYSLIP_STATUSES,
  pageWindow,
  type PayslipRowDto,
  type PayslipStatus,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input, Select } from '@/components/ui/field';
import { HubLayout } from '@/components/ui/hub-layout';
import { failureOf } from '@/lib/api-kernel';
import { listPayslips } from '@/lib/api-payslips';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { PayslipTable } from './_components/payslip-table';

export const metadata: Metadata = { title: 'Payslips · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/payroll/payslips';

export default async function PayslipsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; page?: string }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canRead = can('payroll.payslip.publish') || can('payroll.run.read');
  const params = await searchParams;
  const status =
    params.status !== undefined && (PAYSLIP_STATUSES as readonly string[]).includes(params.status)
      ? (params.status as PayslipStatus)
      : undefined;
  const q = params.q;
  const requestedPage = Math.max(1, Number(params.page ?? '1') || 1);
  let window = pageWindow(requestedPage, 25);
  let rows: PayslipRowDto[] = [];
  let total = 0;
  let problem: string | null = null;

  if (canRead) {
    try {
      const result = await listPayslips(session, {
        ...(status === undefined ? {} : { status }),
        ...(q === undefined || q === '' ? {} : { q }),
        limit: 25,
        offset: (requestedPage - 1) * 25,
      });
      rows = result.rows;
      total = result.total;
      window = pageWindow(requestedPage, 25, total);
    } catch (err) {
      problem = failureOf(err).message;
    }
  }

  const rawParams: Record<string, string | string[] | undefined> = {
    ...(params.status === undefined ? {} : { status: params.status }),
    ...(params.q === undefined ? {} : { q: params.q }),
    ...(params.page === undefined ? {} : { page: params.page }),
  };

  return (
    <HubLayout entryId="people.payroll" title="Payslips" activeHref={PATH} can={can}>
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include payslips." />
      ) : problem !== null ? (
        <Alert
          tone="error"
          role="alert"
          title={problem}
          actions={<Link href={PATH}>Reload</Link>}
        />
      ) : (
        <>
          <form
            noValidate
            method="get"
            action={PATH}
            style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}
          >
            <Field label="Search">
              {(control) => (
                <Input
                  {...control}
                  name="q"
                  defaultValue={q ?? ''}
                  placeholder="Employee name or code"
                />
              )}
            </Field>
            <Field label="Status">
              {(control) => (
                <Select {...control} name="status" defaultValue={status ?? ''}>
                  <option value="">All</option>
                  <option value="draft">Draft</option>
                  <option value="final">Final</option>
                  <option value="published">Published</option>
                  <option value="unpublished">Unpublished</option>
                </Select>
              )}
            </Field>
            <Button type="submit" variant="secondary">
              Filter
            </Button>
          </form>
          {rows.length === 0 ? (
            <EmptyState title="No payslips yet." />
          ) : (
            <>
              <PayslipTable rows={rows} />
              <ListPager
                pathname={PATH}
                current={rawParams}
                window={window}
                total={total}
                label="Payslip pages"
              />
            </>
          )}
        </>
      )}
    </HubLayout>
  );
}
