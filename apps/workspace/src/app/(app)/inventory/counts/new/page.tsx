import { randomUUID } from 'node:crypto';

import { SETTING_DEFAULTS } from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getInventoryCountBlindDefault } from '@/lib/api-admin';
import { listCatalogCategories } from '@/lib/api-catalogue';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { CountForm } from '../_components/count-form';
import { countFailure, NO_COUNT_ACCESS } from '../_lib/failure';
import { STOCK_COUNTS_PATH } from '../_lib/model';

export const metadata: Metadata = { title: 'New count · Business OS' };
export const dynamic = 'force-dynamic';

export default async function NewCountPage() {
  const path = `${STOCK_COUNTS_PATH}/new`;
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  const frame = (children: React.ReactNode) => (
    <Page width="narrow">
      <Breadcrumb items={[{ label: 'Counts', href: STOCK_COUNTS_PATH }, { label: 'New count' }]} />
      <PageHeader title="New count" />
      {children}
    </Page>
  );
  if (!can('inventory.count.manage'))
    return frame(<Alert tone="info" role="status" title={NO_COUNT_ACCESS} />);

  const loadFormData = () =>
    Promise.all([
      listCatalogCategories(session, ['active']),
      getInventoryCountBlindDefault(session),
    ]);
  let formData: Awaited<ReturnType<typeof loadFormData>>;
  try {
    formData = await loadFormData();
  } catch (error) {
    return frame(
      <Alert tone="error" role="alert">
        {countFailure(error)}
      </Alert>,
    );
  }

  const [categories, blindSetting] = formData;
  return frame(
    <CountForm
      blindDefault={
        typeof blindSetting.value === 'boolean'
          ? blindSetting.value
          : Boolean(SETTING_DEFAULTS['inventory.count.blind_default'])
      }
      categories={categories.map(({ id, code, name }) => ({ id, code, name }))}
      idempotencyKey={randomUUID()}
    />,
  );
}
