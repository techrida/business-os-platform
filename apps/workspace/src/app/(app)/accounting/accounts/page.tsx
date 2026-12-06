import { randomUUID } from 'node:crypto';

import type {
  GlAccountDto,
  GlAccountLinkDto,
  GlAccountRoleDto,
  GlConfigChangeDto,
  GlLinkOwnerDto,
} from '@bos/contracts';
import type { Metadata } from 'next';

import { isGuid } from '@/components/p2/customers/format';
import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import {
  listGlAccountLinks,
  listGlAccountRoles,
  listGlAccounts,
  listGlConfigChanges,
  listGlLinkOwners,
} from '@/lib/api-gl';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval, type RecordApproval } from '@/lib/record-approval.server';

import { AccountDialog } from './_components/account-dialog';
import { AccountTree } from './_components/account-tree';
import { PendingChanges } from './_components/pending-changes';
import { RolesAndLinks } from './_components/roles-and-links';
import { glFailure, type GlFailure } from './_lib/failure';
import { initialGlFormState } from './_lib/state';
import { loadDefaultChartAction } from './actions';

export const metadata: Metadata = { title: 'Chart of accounts · Business OS' };
export const dynamic = 'force-dynamic';

const PAGE = '/accounting/accounts';

interface Loaded {
  accounts: GlAccountDto[];
  pending: GlConfigChangeDto[];
  roles: GlAccountRoleDto[];
  owners: GlLinkOwnerDto[];
  links: GlAccountLinkDto[];
  approval: RecordApproval | null;
}

export default async function ChartOfAccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; change?: string }>;
}) {
  const session = await requireStaffSession(PAGE);
  const can = await getPermissionCheck(session);
  const canRead = can('gl.account.read');
  const canWrite = can('gl.account.write');
  const params = await searchParams;
  const view = params.view === 'links' ? 'links' : 'tree';
  const changeId = typeof params.change === 'string' ? params.change : undefined;

  let data: Loaded | undefined;
  let problem: GlFailure | undefined;
  if (canRead) {
    try {
      const [accounts, pending, extra] = await Promise.all([
        listGlAccounts(session),
        listGlConfigChanges(session, { status: 'pending_approval' }),
        view === 'links'
          ? Promise.all([
              listGlAccountRoles(session),
              listGlLinkOwners(session),
              listGlAccountLinks(session),
            ])
          : Promise.resolve([[], [], []] as const),
      ]);
      const selected =
        changeId !== undefined && isGuid(changeId)
          ? pending.items.find((change) => change.id === changeId)
          : undefined;
      const approval = selected
        ? await loadRecordApproval(session, selected.approvalRequestId)
        : null;
      data = {
        accounts,
        pending: pending.items,
        roles: [...extra[0]],
        owners: [...extra[1]],
        links: [...extra[2]],
        approval,
      };
    } catch (err) {
      problem = glFailure(err, 'load');
    }
  }

  const actions = canRead ? (
    <>
      <LinkButton variant="secondary" href={`${PAGE}/export`} native>
        Export CSV
      </LinkButton>
      {canWrite && data !== undefined && data.accounts.length === 0 ? (
        <TransactionFormDialog
          trigger="Load default chart"
          title="Load the default chart"
          description="Adds the example accounts, links each bank and expense account, and sets the account roles. Every row is marked Example until an accountant signs it off."
          submit="Load default chart"
          successMessage="Default chart loaded"
          initial={initialGlFormState(randomUUID())}
          action={loadDefaultChartAction}
          reloadHref={PAGE}
        >
          {() => null}
        </TransactionFormDialog>
      ) : null}
      {canWrite && view === 'tree' ? (
        <AccountDialog mode="create" accounts={data?.accounts ?? []} />
      ) : null}
    </>
  ) : undefined;

  return (
    <HubLayout
      entryId="finance.ledger"
      title="Chart of accounts"
      activeHref={PAGE}
      can={can}
      actions={actions}
    >
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include the chart of accounts." />
      ) : (
        <>
          <nav aria-label="Chart of accounts views" style={{ display: 'flex', gap: 8 }}>
            <LinkButton
              variant={view === 'tree' ? 'primary' : 'secondary'}
              href={PAGE}
              aria-current={view === 'tree' ? 'page' : undefined}
            >
              Accounts
            </LinkButton>
            <LinkButton
              variant={view === 'links' ? 'primary' : 'secondary'}
              href={`${PAGE}?view=links`}
              aria-current={view === 'links' ? 'page' : undefined}
            >
              Roles and links
            </LinkButton>
          </nav>
          {problem !== undefined || data === undefined ? (
            <Alert
              tone={problem?.status === 403 ? 'info' : 'error'}
              role="alert"
              title={problem?.message ?? 'The chart of accounts did not load.'}
              actions={problem?.status === 403 ? null : <a href={PAGE}>Reload this page</a>}
            />
          ) : (
            <>
              {data.pending.length > 0 ? (
                <PendingChanges
                  changes={data.pending}
                  selectedId={changeId ?? null}
                  approval={data.approval}
                  canWrite={canWrite}
                />
              ) : null}
              {view === 'tree' ? (
                data.accounts.length === 0 ? (
                  <EmptyState title="No accounts yet. Load the default chart or add the first account." />
                ) : (
                  <AccountTree accounts={data.accounts} canWrite={canWrite} />
                )
              ) : (
                <RolesAndLinks
                  roles={data.roles}
                  owners={data.owners}
                  links={data.links}
                  accounts={data.accounts}
                  canWrite={canWrite}
                />
              )}
            </>
          )}
        </>
      )}
    </HubLayout>
  );
}
