import { HsCodePolicySchema } from '@bos/contracts';
import { Page, PageHeader } from '@/components/ui/page';
import { getSetting } from '@/lib/api-admin';
import { loadCatalog } from '@/lib/api-master-data';
import { BackToSettings } from '../_components/back-link';
import { getPermissionCheck } from '@/lib/live-permissions';
import { canOpenSection, settingsSection } from '@/lib/settings-nav';
import { EmptyState } from '@/components/ui/empty-state';
import { requireSession } from '../guard';
import { ReferenceEditor } from './reference-editor';
export default async function LineItemsPage() {
  const section = settingsSection('line-items');
  const session = await requireSession(section.href);
  if (!canOpenSection(section, await getPermissionCheck(session))) {
    return (
      <Page>
        <BackToSettings />
        <PageHeader title="Line items" />
        <EmptyState title="You don't have access to Line items">
          Ask a finance settings editor for help.
        </EmptyState>
      </Page>
    );
  }
  const [catalog, policy] = await Promise.all([
    loadCatalog(session),
    getSetting(session, 'tax.hs_code'),
  ]);
  return (
    <Page>
      <BackToSettings />
      <PageHeader title="Line items" />
      <ReferenceEditor
        catalog={catalog}
        mode={HsCodePolicySchema.parse(policy.value).mode}
        version={policy.version}
      />
    </Page>
  );
}
