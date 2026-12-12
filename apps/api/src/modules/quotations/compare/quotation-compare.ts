import {
  richTextToPlain,
  trimPercent,
  type CompareField,
  type CompareLine,
  type PaymentMilestoneDto,
  type QuotationCompareDto,
  type QuotationLineDto,
  type QuotationVersionDto,
} from '@bos/contracts';

export type PaymentTermNames = ReadonlyMap<string, string>;

/** Values stay decimal strings; null means absent rather than an empty string. */
export function compareField(
  key: string,
  label: string,
  from: string | null,
  to: string | null,
): CompareField {
  return {
    key,
    label,
    from,
    to,
    change: from === to ? 'same' : from === null ? 'added' : to === null ? 'removed' : 'changed',
  };
}

const plain = (value: string | null): string | null => richTextToPlain(value).trim() || null;
const milestoneText = (milestone: PaymentMilestoneDto | undefined): string | null =>
  milestone === undefined
    ? null
    : `${milestone.label}: ${trimPercent(milestone.percent)}%${milestone.dueDescription ? ` (${milestone.dueDescription})` : ''}`;

/** Pure comparison of the two permission-filtered version answers, in the caller's order. */
export function compareVersions(
  from: QuotationVersionDto,
  to: QuotationVersionDto,
  paymentTermNames: PaymentTermNames,
): QuotationCompareDto {
  const taxLabels = new Map(
    [...from.taxSummary, ...to.taxSummary].map((tax) => [tax.taxCodeId, tax.label]),
  );
  const aLines = new Map(from.lines.map((line) => [line.lineNo, line]));
  const bLines = new Map(to.lines.map((line) => [line.lineNo, line]));
  const positions = [...new Set([...aLines.keys(), ...bLines.keys()])].sort((a, b) => a - b);
  const lines: CompareLine[] = positions.map((position) => {
    const a = aLines.get(position);
    const b = bLines.get(position);
    const withCost = (a !== undefined && 'unitCost' in a) || (b !== undefined && 'unitCost' in b);
    const lineValues = (line: QuotationLineDto | undefined): [string, string, string | null][] => [
      ['description', 'Description', line?.description ?? null],
      ['quantity', 'Quantity', line?.quantity ?? null],
      ['unit', 'Unit', line?.uom ?? null],
      ['unitPrice', 'Unit price', line?.unitPrice ?? null],
      ['discount', 'Discount', line?.discountAlloc ?? null],
      [
        'taxCode',
        'Tax code',
        line === undefined ? null : (taxLabels.get(line.taxCodeId) ?? line.taxCodeId),
      ],
      ['lineTotal', 'Line total', line?.taxable ?? null],
      ...(withCost
        ? [['unitCost', 'Unit cost', line?.unitCost ?? null] as [string, string, string | null]]
        : []),
    ];
    const old = lineValues(a);
    const fields = lineValues(b).map(([key, label, value], i) =>
      compareField(key, label, old[i]![2], value),
    );
    return {
      position,
      fields,
      change:
        a === undefined
          ? 'added'
          : b === undefined
            ? 'removed'
            : fields.some((field) => field.change !== 'same')
              ? 'changed'
              : 'same',
    };
  });
  const totals = (
    [
      ['subtotal', 'Subtotal'],
      ['discountAmount', 'Discount'],
      ['taxableAmount', 'Taxable amount'],
      ['taxAmount', 'Tax'],
      ['total', 'Total'],
    ] as const
  ).map(([key, label]) => compareField(key, label, from.totals[key], to.totals[key]));
  if ('internalCostTotal' in from || 'internalCostTotal' in to)
    totals.push(
      compareField(
        'internalCostTotal',
        'Internal cost',
        from.internalCostTotal ?? null,
        to.internalCostTotal ?? null,
      ),
    );
  if ('marginPct' in from || 'marginPct' in to)
    totals.push(
      compareField('marginPct', 'Margin %', from.marginPct ?? null, to.marginPct ?? null),
    );
  const termsValues = (v: QuotationVersionDto): [string, string, string | null][] => [
    ['currency', 'Currency', v.currency],
    ['issueDate', 'Issue date', v.issueDate],
    ['validUntil', 'Valid until', v.validUntil],
    [
      'paymentTerm',
      'Payment terms',
      v.paymentTermId === null
        ? null
        : (paymentTermNames.get(v.paymentTermId) ?? 'Inactive payment term'),
    ],
    [
      'quotationDiscount',
      'Quotation discount',
      v.discount === null
        ? null
        : v.discount.mode === 'pct'
          ? `${trimPercent(v.discount.value)}%`
          : v.discount.value,
    ],
    ['scope', 'Scope', plain(v.scope)],
    ['assumptions', 'Assumptions', plain(v.assumptions)],
    ['exclusions', 'Exclusions', plain(v.exclusions)],
    ['deliveryTimeline', 'Delivery timeline', plain(v.deliveryTimeline)],
    ['termsAndConditions', 'Terms and conditions', plain(v.termsAndConditions)],
  ];
  const oldTerms = termsValues(from);
  const terms = termsValues(to).map(([key, label, value], i) =>
    compareField(key, label, oldTerms[i]![2], value),
  );
  const schedule = Array.from(
    { length: Math.max(from.paymentSchedule.length, to.paymentSchedule.length) },
    (_, i) =>
      compareField(
        `milestone-${i + 1}`,
        `Milestone ${i + 1}`,
        milestoneText(from.paymentSchedule[i]),
        milestoneText(to.paymentSchedule[i]),
      ),
  );
  const side = (v: QuotationVersionDto) => ({
    versionId: v.id,
    revisionNo: v.revisionNo,
    status: v.status,
  });
  return {
    quotationId: to.quotationId,
    from: side(from),
    to: side(to),
    lines,
    totals,
    terms,
    schedule,
  };
}
