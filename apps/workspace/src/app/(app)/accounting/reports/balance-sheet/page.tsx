import { kathmanduDateString } from '@bos/locale';
import type { StatementDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';

import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { HubLayout } from '@/components/ui/hub-layout';
import { getBalanceSheet } from '@/lib/api-gl-reports';
import { apiCodeOf } from '@/lib/api-code';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';

import { StatementNotices } from '../_components/statement-notices';
import { StatementTable } from '../_components/statement-table';

export const metadata: Metadata = { title: 'Balance sheet · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/accounting/reports/balance-sheet';
const ISO_DATE = z.iso.date();

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function BalanceSheetPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  if (!can('gl.report.read')) {
    return (
      <HubLayout
        entryId="finance.ledger"
        title="Balance sheet"
        activeHref="/accounting/reports"
        can={can}
      >
        <Alert tone="info" role="alert">
          Your roles do not include the statements.
        </Alert>
      </HubLayout>
    );
  }

  const params = await searchParams;
  const today = kathmanduDateString(new Date());
  const requestedAsOf = first(params.asOf);
  const asOf = requestedAsOf && ISO_DATE.safeParse(requestedAsOf).success ? requestedAsOf : today;
  const requestedCompare = first(params.compareAsOf);
  const compareAsOf =
    requestedCompare && ISO_DATE.safeParse(requestedCompare).success ? requestedCompare : undefined;
  let dto: StatementDto | null = null;
  try {
    dto = await getBalanceSheet(session, {
      asOf,
      ...(compareAsOf ? { compareAsOf } : {}),
    });
  } catch (error) {
    if (apiCodeOf(error) !== 'report_layout_missing') throw error;
  }

  const exportParams = new URLSearchParams({ asOf });
  if (compareAsOf) exportParams.set('compareAsOf', compareAsOf);
  return (
    <HubLayout
      entryId="finance.ledger"
      title="Balance sheet"
      activeHref="/accounting/reports"
      can={can}
      actions={<Link href={`${PATH}/export?${exportParams.toString()}`}>Export CSV</Link>}
    >
      <form method="get" action={PATH} noValidate style={{ display: 'grid', gap: 16 }}>
        <Field label="As of">
          {(control) => <DatePicker {...control} name="asOf" defaultValue={asOf} required />}
        </Field>
        <Field label="Compare with" optional>
          {(control) => (
            <DatePicker {...control} name="compareAsOf" defaultValue={compareAsOf ?? ''} />
          )}
        </Field>
        <button type="submit">Show</button>
      </form>
      <StatementNotices dto={dto} canEditLayouts={can('settings.finance.write')} />
      {dto ? <StatementTable statement={dto} numberSystems={await getNumberSystems()} /> : null}
    </HubLayout>
  );
}
