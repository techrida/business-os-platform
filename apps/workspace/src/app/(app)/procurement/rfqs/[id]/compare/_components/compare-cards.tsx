import { Badge } from '@/components/ui/badge';
import { money } from '@/lib/kernel-format';

import css from '../compare.module.css';
import {
  diffText,
  quantityNote,
  summaryRows,
  VendorName,
  type CompareProps,
} from './compare-lines';

/** The phone layout: one card per vendor with its totals and terms, then each line it quoted. */
export function CompareCards({ view, numberSystems }: CompareProps) {
  const rows = summaryRows(view, numberSystems);
  return (
    <>
      {view.vendors.map((vendor, i) => (
        <section key={vendor.quotationId} aria-label={vendor.vendorName} className={css.card}>
          <h2 className={css.cardTitle}>
            <VendorName vendor={vendor} />
          </h2>
          <dl className={css.facts}>
            {rows.map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd>{row.text(vendor)}</dd>
              </div>
            ))}
          </dl>
          <ul className={css.lines}>
            {view.lines.map((line) => {
              const cell = line.cells[i];
              return (
                <li key={line.purchaseRequestLineId}>
                  <span>
                    {line.lineNo}. {line.description}
                  </span>
                  {cell === undefined || !cell.quoted ? (
                    <span className={css.meta}>Not quoted</span>
                  ) : (
                    <>
                      <span className={css.meta}>
                        Line total (NPR) {money(cell.lineTotalNpr ?? '', 'NPR', numberSystems)}
                        {cell.isLowest ? (
                          <>
                            {' '}
                            <Badge tone="success">Lowest</Badge>
                          </>
                        ) : null}
                      </span>
                      {quantityNote(cell, line) === null ? null : (
                        <span className={css.meta}>{quantityNote(cell, line)}</span>
                      )}
                      <span className={css.meta}>
                        Against estimate{' '}
                        {diffText(
                          cell.diffFromEstimateNpr,
                          cell.diffFromEstimatePct,
                          numberSystems,
                        )}
                      </span>
                      <span className={css.meta}>
                        Against lowest{' '}
                        {diffText(cell.diffFromLowestNpr, cell.diffFromLowestPct, numberSystems)}
                      </span>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
