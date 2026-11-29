import type { QuotationListItem } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';

import { money } from '@/lib/kernel-format';

export interface ConfirmOption {
  /** The quotation's `currentVersionId`: the version the order is confirmed from. */
  versionId: string;
  /** The quotation's number, named in the credit override so the person knows which deal it releases. */
  number: string;
  /** Number, customer and total, already worded by the server. */
  label: string;
}

/** The accepted quotations the confirm picker offers: those with no confirmed or completed order yet. */
export const CONFIRMABLE = { status: 'accepted', withoutConfirmedOrder: true } as const;

export const toConfirmOption = (
  q: QuotationListItem,
  numberSystems: NumberSystems,
): ConfirmOption => ({
  versionId: q.currentVersionId,
  number: q.number,
  label: `${q.number} · ${q.customerName} · ${money(q.total, q.currency, numberSystems)}`,
});
