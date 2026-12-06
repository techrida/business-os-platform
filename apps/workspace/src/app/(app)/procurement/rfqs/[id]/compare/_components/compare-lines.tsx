import type {
  RfqComparisonCell,
  RfqComparisonLine,
  RfqComparisonVendor,
  RfqComparisonView,
} from '@bos/contracts';
import { Dec, type NumberSystems } from '@bos/locale';
import type { ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { RichText } from '@/components/ui/rich-text';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

import { qtyText } from '../../../../orders/_lib/model';
import css from '../compare.module.css';

export interface CompareProps {
  view: RfqComparisonView;
  numberSystems: NumberSystems;
}

/** A difference in NPR as words: below, above or the same, with its percent when there is one. */
export function diffText(
  npr: string | null,
  pct: string | null,
  numberSystems: NumberSystems,
): string {
  if (npr === null) return '—';
  if (npr === '0.00') return 'Same';
  const below = npr.startsWith('-');
  const amount = money(below ? npr.slice(1) : npr, 'NPR', numberSystems);
  const percent = pct === null ? '' : ` (${pct.replace(/^-/, '')}%)`;
  return `${amount} ${below ? 'below' : 'above'}${percent}`;
}

/** "Quantity differs: N" when the vendor quoted another quantity than the request line, else null. */
export function quantityNote(cell: RfqComparisonCell, line: RfqComparisonLine): string | null {
  if (cell.quantity === null || new Dec(cell.quantity).eq(new Dec(line.quantity))) return null;
  return `Quantity differs: ${qtyText(cell.quantity)}`;
}

/** The summary rows under the lines, shared with the phone cards: label and text per vendor. */
export function summaryRows(
  view: RfqComparisonView,
  numberSystems: NumberSystems,
): { label: string; text: (v: RfqComparisonVendor) => ReactNode }[] {
  const npr = (amount: string) => money(amount, 'NPR', numberSystems);
  const rows: { label: string; text: (v: RfqComparisonVendor) => ReactNode }[] = [
    { label: 'Subtotal', text: (v) => npr(v.subtotalNpr) },
    { label: 'Tax', text: (v) => npr(v.taxNpr) },
    { label: 'Total', text: (v) => npr(v.totalNpr) },
    {
      label: 'Delivery days',
      text: (v) => (v.deliveryDays === null ? 'Not given' : `${v.deliveryDays} days`),
    },
    { label: 'Warranty', text: (v) => v.warranty ?? 'Not given' },
    {
      label: 'Terms',
      text: (v) => (v.terms === null ? 'Not given' : <RichText value={v.terms} />),
    },
  ];
  const first = view.vendors[0];
  if (first !== undefined && 'score' in first) {
    rows.push({ label: 'Score', text: (v) => v.score ?? 'Not scored' });
  }
  return rows;
}

/** The vendor's name with the Recommended badge after it. */
export function VendorName({ vendor }: { vendor: RfqComparisonVendor }) {
  return (
    <>
      {vendor.vendorName}
      {vendor.isRecommended ? (
        <>
          {' '}
          <Badge tone="success">Recommended</Badge>
        </>
      ) : null}
    </>
  );
}

/** Every request line side by side for each vendor that quoted, then the totals and terms per vendor. */
export function CompareLines({ view, numberSystems }: CompareProps) {
  const { vendors } = view;
  return (
    <Table caption="Line comparison" stickyFirstColumn minWidth={360 + 480 * vendors.length}>
      <thead>
        <tr>
          <Th rowSpan={2}>Line</Th>
          {vendors.map((v) => (
            <Th key={v.quotationId} colSpan={4} scope="colgroup">
              <VendorName vendor={v} />
            </Th>
          ))}
        </tr>
        <tr className={css.subhead}>
          {vendors.map((v) => (
            <VendorHeads key={v.quotationId} />
          ))}
        </tr>
      </thead>
      <tbody>
        {view.lines.map((line) => (
          <tr key={line.purchaseRequestLineId}>
            <Td>
              {line.lineNo}. {line.description}
              <span className={css.meta}>
                {line.quantity} {line.uom} · estimate{' '}
                {money(line.estimatedAmountNpr, 'NPR', numberSystems)}
              </span>
            </Td>
            {line.cells.map((cell, i) => {
              const vendor = vendors[i];
              if (!cell.quoted || vendor === undefined) {
                return (
                  <Td key={cell.quotationId} colSpan={4}>
                    Not quoted
                  </Td>
                );
              }
              return (
                <QuotedCells
                  key={cell.quotationId}
                  unitPrice={money(cell.unitPrice ?? '', vendor.currency, numberSystems)}
                  lineTotal={money(cell.lineTotalNpr ?? '', 'NPR', numberSystems)}
                  isLowest={cell.isLowest}
                  quantityNote={quantityNote(cell, line)}
                  againstEstimate={diffText(
                    cell.diffFromEstimateNpr,
                    cell.diffFromEstimatePct,
                    numberSystems,
                  )}
                  againstLowest={diffText(
                    cell.diffFromLowestNpr,
                    cell.diffFromLowestPct,
                    numberSystems,
                  )}
                />
              );
            })}
          </tr>
        ))}
        {summaryRows(view, numberSystems).map((row) => (
          <tr key={row.label}>
            <Th scope="row">{row.label}</Th>
            {vendors.map((v) => (
              <Td key={v.quotationId} colSpan={4} align="end" className={css.text}>
                {row.text(v)}
              </Td>
            ))}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function VendorHeads() {
  return (
    <>
      <Th align="end">Unit price</Th>
      <Th align="end">Line total (NPR)</Th>
      <Th align="end">Against estimate</Th>
      <Th align="end">Against lowest</Th>
    </>
  );
}

function QuotedCells(props: {
  unitPrice: string;
  lineTotal: string;
  isLowest: boolean;
  quantityNote: string | null;
  againstEstimate: string;
  againstLowest: string;
}) {
  return (
    <>
      <Td align="end">{props.unitPrice}</Td>
      <Td align="end">
        {props.lineTotal}
        {props.isLowest ? (
          <>
            {' '}
            <Badge tone="success">Lowest</Badge>
          </>
        ) : null}
        {props.quantityNote === null ? null : (
          <span className={css.meta}>{props.quantityNote}</span>
        )}
      </Td>
      <Td align="end">{props.againstEstimate}</Td>
      <Td align="end">{props.againstLowest}</Td>
    </>
  );
}
