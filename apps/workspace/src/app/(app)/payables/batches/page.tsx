import { randomUUID } from 'node:crypto';

import { PayoutBatchStatusSchema, type Permission } from '@bos/contracts';
import type { Metadata } from 'next';

import layout from '@/components/p3/list.module.css';
import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { TabNav } from '@/components/ui/tab-nav';
import { getSetting } from '@/lib/api-admin';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { listPayoutBatches } from '@/lib/api-payout-batches';
import { listPayouts } from '@/lib/api-payouts';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getGrants, hasGrant } from '@/lib/grants';
import { visibleTabs } from '@/lib/registry/assemble';

import { BatchFormatWarnings, BatchTable } from './_components/batch-table';
import { BankFileFormatCard } from './_components/bank-file-format-card';
import { FormatNotConfirmed } from './_components/format-not-confirmed';
import { NewBatchDialog } from './_components/new-batch-dialog';
import { batchFailure } from './_lib/failure';
import { BATCH_STATUS } from './_lib/model';

export const metadata: Metadata = { title: 'Payment batches · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/payables/batches';
const SETTING = 'payables.bank_file_format_confirmed';

export default async function BatchesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession(PATH);
  const grants = await getGrants(session);
  const canRecord = hasGrant(grants, 'payables.payout.record');
  const canConfirm = hasGrant(grants, 'payables.payout.confirm');
  const canSee = canRecord || canConfirm;
  if (!canSee) {
    return (
      <Page>
        <Alert tone="info" role="alert">
          Your roles do not include payments made.
        </Alert>
      </Page>
    );
  }

  const params = await searchParams;
  const rawStatus =
    typeof params.status === 'string' ? PayoutBatchStatusSchema.safeParse(params.status) : null;
  const status = rawStatus?.success ? rawStatus.data : undefined;
  const fromBankAccountId =
    typeof params.fromBankAccountId === 'string' ? params.fromBankAccountId : undefined;
  const settingAccess =
    hasGrant(grants, 'settings.finance.write') || hasGrant(grants, 'admin.settings.write');
  const numberSystemsRead = getNumberSystems();
  const [result, accounts, payoutResult, setting, numberSystems] = await Promise.all([
    listPayoutBatches(session, {
      ...(status !== undefined ? { status } : {}),
      ...(fromBankAccountId !== undefined ? { fromBankAccountId } : {}),
      limit: 100,
      offset: 0,
    })
      .then((value) => ({ value, error: null as string | null }))
      .catch((err: unknown) => ({
        value: { items: [], total: 0 },
        error: batchFailure(err).message,
      })),
    canRecord ? listCompanyBankAccounts(session).catch(() => []) : Promise.resolve([]),
    canRecord
      ? listPayouts(session, { status: ['recorded'], limit: 100, offset: 0 }).catch(() => ({
          items: [],
          total: 0,
        }))
      : Promise.resolve({ items: [], total: 0 }),
    settingAccess ? getSetting(session, SETTING).catch(() => null) : Promise.resolve(null),
    numberSystemsRead,
  ]);
  const can = (permission: string) => hasGrant(grants, permission as Permission);
  const formatConfirmed =
    setting !== null
      ? setting.value === true
      : result.value.items.length > 0 && result.value.items.every((batch) => batch.formatConfirmed);

  return (
    <Page>
      <PageHeader
        title="Payment batches"
        actions={
          canRecord ? (
            <NewBatchDialog
              payouts={payoutResult.items}
              accounts={accounts}
              idempotencyKey={randomUUID()}
              numberSystems={numberSystems}
            />
          ) : null
        }
      />
      <TabNav
        label="Finance"
        items={visibleTabs('core.payments', can).map((tab) => ({
          href: tab.href,
          label: tab.label,
        }))}
        activeHref={PATH}
      />
      {settingAccess ? (
        <BankFileFormatCard confirmed={formatConfirmed} version={setting?.version ?? null} />
      ) : null}
      {!formatConfirmed ? <FormatNotConfirmed /> : null}
      {result.error !== null ? (
        <Alert tone="error" role="alert">
          {result.error}
        </Alert>
      ) : (
        <div className={layout.results}>
          <BatchFormatWarnings items={result.value.items} />
          <BatchTable
            items={result.value.items}
            total={result.value.total}
            numberSystems={numberSystems}
          />
        </div>
      )}
      {status ? <p className="sr-only">Filtered by {BATCH_STATUS[status].text}</p> : null}
    </Page>
  );
}
