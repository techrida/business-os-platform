import type { Metadata } from 'next';

import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { listAdminTaxCodes } from '@/lib/api-master-data';
import { listAllWithholdingCodes } from '@/lib/api-withholding-codes';

import { BackToSettings } from '../_components/back-link';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { todayInKathmandu } from '../format';
import { requireSection } from '../guard';
import { section } from '../section';
import { SectionError } from '../ui';
import { TaxCodesManager } from './tax-codes-manager';
import { WithholdingCodesManager } from './withholding-codes-manager';

export const metadata: Metadata = { title: 'Tax · Business OS' };

/**
 * VAT and withholding codes. The `tax.vat_rate` setting keeps its key, default and save/reset actions, but no card
 * shows it, because nothing reads it (round 5, UX1; Kuu decided to hide it).
 */
export default async function TaxPage() {
  const session = await requireSection('tax');
  const [vat, withholding] = await Promise.all([
    section('view VAT codes', () => listAdminTaxCodes(session)),
    section('view withholding codes', () => listAllWithholdingCodes(session)),
  ]);

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Tax"
        description="The VAT and withholding codes documents can use. Every change is recorded in the audit trail."
      />
      <div className={styles.column}>
        <Panel
          title="VAT codes"
          description="The codes quotations, orders and bills can use, with the rate in force today."
        >
          {!vat.ok ? (
            <SectionError message={vat.message} />
          ) : (
            <TaxCodesManager codes={vat.data} today={todayInKathmandu()} />
          )}
        </Panel>

        <Panel
          title="Withholding codes"
          description="TDS codes bills and receipts can use. A code marked Example has not been reviewed by an accountant."
        >
          {!withholding.ok ? (
            <SectionError message={withholding.message} />
          ) : (
            <WithholdingCodesManager codes={withholding.data} today={todayInKathmandu()} />
          )}
        </Panel>
      </div>
    </Page>
  );
}
