import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import {
  listGlAccounts,
  listGlConfigChanges,
  listGlAccountRoles,
  listGlLinkOwners,
  listGlAccountLinks,
} from '@/lib/api-gl';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval, type RecordApproval } from '@/lib/record-approval.server';
import type {
  GlAccountDto,
  GlConfigChangeDto,
  GlAccountRoleDto,
  GlLinkOwnerDto,
  GlAccountLinkDto,
} from '@bos/contracts';

import { AccountDialog, LoadDefaultChart } from './_components/account-dialog';
import { AccountTree } from './_components/account-tree';
import { PendingChanges } from './_components/pending-changes';
import { RolesAndLinks } from './_components/roles-and-links';
import { glFailure } from './_lib/failure';
import styles from './accounts.module.css';

export const metadata: Metadata = { title: 'Chart of accounts · Business OS' };
export const dynamic = 'force-dynamic';
const PATH = '/accounting/accounts';
export default async function ChartOfAccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; change?: string }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canRead = can('gl.account.read');
  const canWrite = can('gl.account.write');
  const params = await searchParams;
  const view = params.view === 'links' ? 'links' : 'tree';
  const changeId = params.change;
  let accounts: GlAccountDto[] = [];
  let pending: GlConfigChangeDto[] = [];
  let roles: GlAccountRoleDto[] = [];
  let owners: GlLinkOwnerDto[] = [];
  let links: GlAccountLinkDto[] = [];
  let approval: RecordApproval | null = null;
  let problem: ReturnType<typeof glFailure> | null = null;
  if (canRead)
    try {
      accounts = await listGlAccounts(session);
      pending = (await listGlConfigChanges(session, { status: 'pending_approval' })).items;
      if (view === 'links')
        [roles, owners, links] = await Promise.all([
          listGlAccountRoles(session),
          listGlLinkOwners(session),
          listGlAccountLinks(session),
        ]);
      const selected =
        changeId && isGuid(changeId) ? pending.find((change) => change.id === changeId) : undefined;
      if (selected) approval = await loadRecordApproval(session, selected.approvalRequestId);
    } catch (err) {
      problem = glFailure(err, 'load');
    }
  const actions =
    canRead && !problem ? (
      <>
        <LinkButton href={PATH + '/export'} variant="secondary">
          Export CSV
        </LinkButton>
        {canWrite && view === 'tree' && (
          <AccountDialog mode="create" accounts={accounts} keySeed={randomUUID()} />
        )}
        {canWrite && accounts.length === 0 && <LoadDefaultChart keySeed={randomUUID()} />}
      </>
    ) : null;
  return (
    <HubLayout
      entryId="finance.ledger"
      title="Chart of accounts"
      activeHref={PATH}
      can={can}
      actions={actions}
    >
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include the chart of accounts." />
      ) : (
        <>
          <nav className={styles.inline} aria-label="Chart view">
            <LinkButton
              href={PATH}
              variant={view === 'tree' ? 'primary' : 'secondary'}
              aria-current={view === 'tree' ? 'page' : undefined}
            >
              Accounts
            </LinkButton>
            <LinkButton
              href={PATH + '?view=links'}
              variant={view === 'links' ? 'primary' : 'secondary'}
              aria-current={view === 'links' ? 'page' : undefined}
            >
              Roles and links
            </LinkButton>
          </nav>
          {problem ? (
            <Alert
              tone={problem.status === 403 ? 'info' : 'error'}
              role="alert"
              title={problem.message}
              actions={
                problem.status !== 403 ? (
                  <LinkButton href={PATH} variant="secondary">
                    Reload
                  </LinkButton>
                ) : null
              }
            />
          ) : (
            <>
              {pending.length > 0 && (
                <PendingChanges
                  changes={pending}
                  selectedId={changeId ?? null}
                  approval={approval}
                  canWrite={canWrite}
                />
              )}
              {view === 'tree' ? (
                accounts.length === 0 ? (
                  <EmptyState title="No accounts yet. Load the default chart or add the first account." />
                ) : (
                  <AccountTree accounts={accounts} canWrite={canWrite} keySeed={randomUUID()} />
                )
              ) : (
                <RolesAndLinks
                  roles={roles}
                  owners={owners}
                  links={links}
                  accounts={accounts}
                  canWrite={canWrite}
                  keySeed={randomUUID()}
                />
              )}
            </>
          )}
        </>
      )}
    </HubLayout>
  );
}
