// What differs between two revisions of one quotation (C33). Pure: no I/O, no clock. The service feeds it the
// two version DTOs the API already serves (cost figures present only when the caller may read them), so a field
// the viewer may not see is absent from both sides and never appears in the answer.
import type {
  CompareChangeKind,
  CompareField,
  PaymentMilestoneDto,
  QuotationCompareDto,
  QuotationLineDto,
  QuotationVersionDto,
} from '@bos/contracts';
import { richTextToPlain, trimPercent } from '@bos/contracts';

/** Display name of a payment term id; an id missing from the map shows as `Inactive payment term`. */
export type PaymentTermNames = ReadonlyMap<string, string>;

const INACTIVE_PAYMENT_TERM = 'Inactive payment term';

/** One compared field: `same` when equal, `added` when only `to` has a value, `removed` when only `from` has one, else `changed`. */
export function compareField(
  key: string,
  label: string,
  from: string | null,
  to: string | null,
): CompareField {
  const change =
    from === to ? 'same' : from === null ? 'added' : to === null ? 'removed' : 'changed';
  return { key, label, from, to, change };
}

/** A term or scope text as the plain string the screen shows; `''` becomes null. */
const plain = (value: string | null | undefined): string | null => {
  const text = richTextToPlain(value).trim();
  return text === '' ? null : text;
};

/** The quotation discount as text: a percentage without trailing zeros, or the amount as stored. */
function discountText(version: QuotationVersionDto): string | null {
  if (version.discount === null) return null;
  return version.discount.mode === 'pct'
    ? `${trimPercent(version.discount.value)}%`
    : version.discount.value;
}

/** A payment term's display name; a term that is gone shows as `Inactive payment term`. */
function paymentTermText(version: QuotationVersionDto, names: PaymentTermNames): string | null {
  if (version.paymentTermId === null) return null;
  return names.get(version.paymentTermId) ?? INACTIVE_PAYMENT_TERM;
}

/** `Advance: 50% (due on delivery)`; null for a milestone a side does not have. */
function milestoneText(milestone: PaymentMilestoneDto | undefined): string | null {
  if (milestone === undefined) return null;
  const due = milestone.dueDescription ? ` (${milestone.dueDescription})` : '';
  return `${milestone.label}: ${trimPercent(milestone.percent)}%${due}`;
}

type TaxLabels = ReadonlyMap<string, string>;

interface LineValue {
  key: string;
  label: string;
  value: (line: QuotationLineDto, taxLabels: TaxLabels) => string | null;
}

const LINE_VALUES: readonly LineValue[] = [
  { key: 'description', label: 'Description', value: (line) => line.description },
  { key: 'quantity', label: 'Quantity', value: (line) => line.quantity },
  { key: 'unit', label: 'Unit', value: (line) => line.uom },
  { key: 'unitPrice', label: 'Unit price', value: (line) => line.unitPrice },
  { key: 'discount', label: 'Discount', value: (line) => line.discountAlloc },
  {
    key: 'taxCode',
    label: 'Tax code',
    value: (line, taxLabels) => taxLabels.get(line.taxCodeId) ?? line.taxCodeId,
  },
  { key: 'lineTotal', label: 'Line total', value: (line) => line.taxable },
];

const UNIT_COST_VALUE: LineValue = {
  key: 'unitCost',
  label: 'Unit cost',
  value: (line) => line.unitCost ?? null,
};

/** What differs between two versions of one quotation. Pure: no I/O, no clock. */
export function compareVersions(
  from: QuotationVersionDto,
  to: QuotationVersionDto,
  paymentTermNames: PaymentTermNames,
): QuotationCompareDto {
  const taxLabels = new Map<string, string>();
  for (const item of from.taxSummary) taxLabels.set(item.taxCodeId, item.label);
  for (const item of to.taxSummary) taxLabels.set(item.taxCodeId, item.label);

  const fromLines = new Map(from.lines.map((line) => [line.lineNo, line]));
  const toLines = new Map(to.lines.map((line) => [line.lineNo, line]));
  const positions = [...new Set([...fromLines.keys(), ...toLines.keys()])].sort((a, b) => a - b);

  const lines = positions.map((position) => {
    const a = fromLines.get(position);
    const b = toLines.get(position);
    // Cost keys are absent for a viewer without quotation.cost.read (never null): compare them only then.
    const withCost = a === undefined ? b !== undefined && 'unitCost' in b : 'unitCost' in a;
    const definitions = withCost ? [...LINE_VALUES, UNIT_COST_VALUE] : LINE_VALUES;
    const fields = definitions.map((definition) =>
      compareField(
        definition.key,
        definition.label,
        a === undefined ? null : definition.value(a, taxLabels),
        b === undefined ? null : definition.value(b, taxLabels),
      ),
    );
    const change: CompareChangeKind =
      a === undefined
        ? 'added'
        : b === undefined
          ? 'removed'
          : fields.some((field) => field.change !== 'same')
            ? 'changed'
            : 'same';
    return { position, change, fields };
  });

  const totals: CompareField[] = [
    compareField('subtotal', 'Subtotal', from.totals.subtotal, to.totals.subtotal),
    compareField(
      'discountAmount',
      'Discount',
      from.totals.discountAmount,
      to.totals.discountAmount,
    ),
    compareField(
      'taxableAmount',
      'Taxable amount',
      from.totals.taxableAmount,
      to.totals.taxableAmount,
    ),
    compareField('taxAmount', 'Tax', from.totals.taxAmount, to.totals.taxAmount),
    compareField('total', 'Total', from.totals.total, to.totals.total),
  ];
  if ('internalCostTotal' in from || 'internalCostTotal' in to) {
    totals.push(
      compareField(
        'internalCostTotal',
        'Internal cost',
        from.internalCostTotal ?? null,
        to.internalCostTotal ?? null,
      ),
    );
  }
  if ('marginPct' in from || 'marginPct' in to) {
    totals.push(
      compareField('marginPct', 'Margin %', from.marginPct ?? null, to.marginPct ?? null),
    );
  }

  const terms: CompareField[] = [
    compareField('currency', 'Currency', from.currency, to.currency),
    compareField('issueDate', 'Issue date', from.issueDate, to.issueDate),
    compareField('validUntil', 'Valid until', from.validUntil, to.validUntil),
    compareField(
      'paymentTerm',
      'Payment terms',
      paymentTermText(from, paymentTermNames),
      paymentTermText(to, paymentTermNames),
    ),
    compareField('quotationDiscount', 'Quotation discount', discountText(from), discountText(to)),
    compareField('scope', 'Scope', plain(from.scope), plain(to.scope)),
    compareField('assumptions', 'Assumptions', plain(from.assumptions), plain(to.assumptions)),
    compareField('exclusions', 'Exclusions', plain(from.exclusions), plain(to.exclusions)),
    compareField(
      'deliveryTimeline',
      'Delivery timeline',
      plain(from.deliveryTimeline),
      plain(to.deliveryTimeline),
    ),
    compareField(
      'termsAndConditions',
      'Terms and conditions',
      plain(from.termsAndConditions),
      plain(to.termsAndConditions),
    ),
  ];

  const milestoneCount = Math.max(from.paymentSchedule.length, to.paymentSchedule.length);
  const schedule = Array.from({ length: milestoneCount }, (_unused, index) =>
    compareField(
      `milestone-${index + 1}`,
      `Milestone ${index + 1}`,
      milestoneText(from.paymentSchedule[index]),
      milestoneText(to.paymentSchedule[index]),
    ),
  );

  return {
    quotationId: to.quotationId,
    from: { versionId: from.id, revisionNo: from.revisionNo, status: from.status },
    to: { versionId: to.id, revisionNo: to.revisionNo, status: to.status },
    lines,
    totals,
    terms,
    schedule,
  };
}
