import { HsCodePolicySchema } from '@bos/contracts';
import { Page, PageHeader } from '@/components/ui/page';
import { getSetting } from '@/lib/api-admin';
import { loadCatalog } from '@/lib/api-master-data';
import { BackToSettings } from '../_components/back-link';
import { requireSection } from '../guard';
import { ReferenceEditor } from './reference-editor';
export default async function LineItemsPage() {
  const session = await requireSection('line-items');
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
