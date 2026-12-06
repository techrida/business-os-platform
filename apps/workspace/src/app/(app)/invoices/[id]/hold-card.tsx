import type { Currency, InvoiceHoldDto } from '@bos/contracts';
import type { CustomerDateFormat, NumberSystems } from '@bos/locale';

/**
 * The invoice's hold (unit C24): the open dispute or on-hold with its reason, the resolved ones, and Put on hold or
 * Resolve. A role without `receivables.hold.manage` sees the card without a button.
 */
export function HoldCard(_props: {
  invoiceId: string;
  currency: Currency;
  holds: InvoiceHoldDto[];
  /** `can('receivables.hold.manage')` from the page. */
  canManage: boolean;
  dateFormat?: CustomerDateFormat | undefined;
  numberSystems?: NumberSystems | undefined;
  reloadHref: string;
}) {
  return null;
}
