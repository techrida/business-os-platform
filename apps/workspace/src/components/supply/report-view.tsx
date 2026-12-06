import type { SupplyReportTable } from '@bos/contracts';
import type { ReactElement } from 'react';

export interface SupplyReportViewProps {
  table: SupplyReportTable;
  exportHref: string;
  canSeeCost: boolean;
}

/** One Supply report (S12, S37): a table of text cells formatted by column kind, a totals row and a CSV link. */
export function SupplyReportView(_props: SupplyReportViewProps): ReactElement {
  throw new Error('not implemented');
}
