import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { StatementIndex } from './_components/statement-index';
import { STATEMENT_LINKS } from './_lib/statement-links';

export const metadata: Metadata = { title: 'Statements · Business OS' };
export const dynamic = 'force-dynamic';

export default async function ReportsIndexPage() {
  const session = await requireStaffSession('/accounting/reports');
  const can = await getPermissionCheck(session);
  return (
    <HubLayout
      entryId="finance.ledger"
      title="Statements"
      activeHref="/accounting/reports"
      can={can}
    >
      {!can('gl.report.read') ? (
        <Alert tone="info" role="alert">
          Your roles do not include the statements.
        </Alert>
      ) : (
        <StatementIndex links={STATEMENT_LINKS} />
      )}
    </HubLayout>
  );
}
