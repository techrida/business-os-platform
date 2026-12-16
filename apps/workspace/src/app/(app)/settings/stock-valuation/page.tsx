import type { Metadata } from 'next';

import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { getStockValuation } from '@/lib/api-gl-stock-valuation';
import { getPermissionCheck } from '@/lib/live-permissions';

import { BackToSettings } from '../_components/back-link';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { todayInKathmandu } from '../format';
import { requireSection } from '../guard';
import { section } from '../section';
import { SectionError } from '../ui';
import { StockValuationCard } from './stock-valuation-card';

export const metadata: Metadata = { title: 'Stock valuation · Business OS' };
export const dynamic = 'force-dynamic';

export default async function StockValuationPage() {
  const session = await requireSection('stock-valuation');
  const can = await getPermissionCheck(session);
  const canStart = can('gl.books.manage');
  const view = await section('view stock valuation', () => getStockValuation(session));

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Stock valuation"
        description="The date from which stock movements reach the books."
      />
      <div className={styles.column}>
        {!view.ok ? (
          <Panel title="Start date">
            <SectionError message={view.message} />
          </Panel>
        ) : (
          <StockValuationCard view={view.data} canStart={canStart} today={todayInKathmandu()} />
        )}
      </div>
    </Page>
  );
}
