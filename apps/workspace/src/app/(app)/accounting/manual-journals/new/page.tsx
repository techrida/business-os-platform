import { randomUUID } from 'node:crypto';

import type { GlAccountDto } from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { HubLayout } from '@/components/ui/hub-layout';
import { listGlAccounts } from '@/lib/api-gl';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ManualJournalForm } from '../_components/manual-journal-form';
import { manualJournalFailure } from '../_lib/failure';

export const metadata: Metadata = { title: 'New manual journal · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/accounting/manual-journals/new';
const LIST_PATH = '/accounting/manual-journals';

export default async function NewManualJournalPage() {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canPrepare = can('gl.journal.prepare');
  let accounts: GlAccountDto[] = [];
  let problem: ReturnType<typeof manualJournalFailure> | null = null;
  if (canPrepare) {
    try {
      accounts = await listGlAccounts(session, { postable: 'true', status: 'active' });
    } catch (err) {
      problem = manualJournalFailure(err, 'load');
    }
  }

  return (
    <HubLayout
      entryId="finance.ledger"
      title="New manual journal"
      activeHref={LIST_PATH}
      can={can}
      actions={
        <LinkButton href={LIST_PATH} variant="secondary">
          Cancel
        </LinkButton>
      }
    >
      {!canPrepare ? (
        <Alert
          tone="info"
          role="alert"
          title="Your roles do not include preparing manual journals."
        />
      ) : problem !== null ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title="Accounts did not load."
          actions={
            <LinkButton href={PATH} variant="secondary">
              Reload
            </LinkButton>
          }
        >
          {problem.message}
        </Alert>
      ) : (
        <ManualJournalForm mode="create" accounts={accounts} idempotencyKey={randomUUID()} />
      )}
    </HubLayout>
  );
}
