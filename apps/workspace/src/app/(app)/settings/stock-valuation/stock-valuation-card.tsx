import type { StockValuationDto } from '@bos/contracts';

import { Alert } from '@/components/ui/alert';
import { Panel } from '@/components/ui/panel';

import { StartStockValuationDialog } from './start-stock-valuation-dialog';

export function StockValuationCard({
  view,
  canStart,
  today,
}: {
  view: StockValuationDto;
  canStart: boolean;
  today: string;
}) {
  return (
    <Panel title="Start date">
      {view.startDate !== null ? (
        <>
          <p>Stock movements reach the books from {view.startDate}.</p>
          <p>This date is fixed.</p>
        </>
      ) : !view.available ? (
        <Alert tone="info">
          Stock valuation can start once receiving and billing are both in place.
        </Alert>
      ) : view.categoriesMissingLinks.length > 0 ? (
        <Alert tone="warning" title="Item categories without an inventory account">
          <ul>
            {view.categoriesMissingLinks.map((category) => (
              <li key={category.ownerId}>{category.label}</li>
            ))}
          </ul>
          <p>Link an inventory account to each of them in the chart of accounts, then come back.</p>
        </Alert>
      ) : (
        <>
          <p>
            Before this date, stock movements stay in the stock ledger only. From this date,
            receipts, sales and adjustments post to the books, and stock on hand is brought in once.
          </p>
          {canStart ? <StartStockValuationDialog version={view.version} today={today} /> : null}
        </>
      )}
    </Panel>
  );
}
