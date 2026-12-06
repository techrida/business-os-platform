// The text sections of a quotation drawn from its frozen template (unit C11): each shown block's body with its merge
// fields filled from the customer view, in the template's order. A body that is exactly one rich field keeps that
// field's markup (rebuilt by richTextToHtml); any other body is plain text, so rich values are flattened first and
// the whole line is escaped. The values come only from the customer view and the company profile, which hold no
// cost, margin or rate.
import {
  BODYLESS_BLOCK_KEYS,
  RICH_MERGE_FIELDS,
  renderMerge,
  richTextToPlain,
  trimPercent,
  type MergeValues,
  type TemplateSnapshot,
} from '@bos/contracts';
import { amountInWords, bsLongOfDay, formatCustomerDate, formatMoney } from '@bos/locale';

import { addressParts, esc, printable, richBlock, type RenderContext } from './layouts/shared';

export interface RenderedBlock {
  key: string;
  title: string;
  /** The full `<section class="block">`. */
  html: string;
}

const SINGLE_FIELD = /^\s*\{\{([^{}]*)\}\}\s*$/;

/** The template's shown text blocks with content, in order; the fixed parts (items, totals, signature) print elsewhere. */
export function renderTemplateBlocks(
  snapshot: TemplateSnapshot,
  values: MergeValues,
): RenderedBlock[] {
  const plain = Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, RICH_MERGE_FIELDS.has(k) ? richTextToPlain(v) : v]),
  );
  const out: RenderedBlock[] = [];
  for (const block of snapshot.blocks) {
    if (!block.shown || BODYLESS_BLOCK_KEYS.has(block.key)) continue;
    const single = SINGLE_FIELD.exec(block.body);
    const merged = single
      ? (values[(single[1] ?? '').trim()] ?? '')
      : renderMerge(block.body, plain);
    const rich = richBlock(merged);
    if (rich === '') continue;
    const html =
      block.title === ''
        ? `<section class="block">${rich}</section>`
        : `<section class="block"><h2>${esc(block.title)}</h2>${rich}</section>`;
    out.push({ key: block.key, title: block.title, html });
  }
  return out;
}

/** One value per quotation merge field, from the customer view and the frozen company profile. */
export function quotationMergeValues(ctx: RenderContext): MergeValues {
  const { view, profile } = ctx;
  const money = (amount: string) =>
    formatMoney(amount, view.currency, { numberSystems: ctx.numberSystems });
  const values: Record<string, string> = {
    'customer.legal_name': view.customer.legalName,
    'customer.address': addressParts(printable(view.customer), view.issuer.country).join(', '),
    'customer.tax_number': view.customer.panVatNo ?? '',
    'contact.name': view.contact?.fullName ?? '',
    'contact.email': view.contact?.email ?? '',
    'quotation.number': `${view.number} Rev ${view.revisionNo}`,
    'quotation.issue_date_ad': formatCustomerDate(view.issueDate, ctx.dateFormat),
    'quotation.issue_date_bs': bsLongOfDay(view.issueDate) ?? '',
    'quotation.valid_until_ad': formatCustomerDate(view.validUntil, ctx.dateFormat),
    'quotation.valid_until_bs': bsLongOfDay(view.validUntil) ?? '',
    'quotation.subtotal': money(view.totals.subtotal),
    'quotation.discount': money(view.totals.discountAmount),
    'quotation.tax_summary': view.taxSummary
      .map((t) => `${t.label} ${trimPercent(t.percent)}%: ${money(t.tax)}`)
      .join('; '),
    'quotation.total': money(view.totals.total),
    'quotation.total_in_words': amountInWords(
      view.totals.total,
      view.currency,
      ctx.numberSystems[view.currency],
    ),
    'quotation.scope': view.scope ?? '',
    'quotation.assumptions': view.assumptions ?? '',
    'quotation.exclusions': view.exclusions ?? '',
    'quotation.delivery_timeline': view.deliveryTimeline ?? '',
    'quotation.terms_and_conditions': view.termsAndConditions ?? '',
    'quotation.payment_schedule': view.paymentSchedule
      .map((m) => `${m.label} ${trimPercent(m.percent)}%: ${money(m.amount)}`)
      .join('; '),
    'quotation.payment_terms': view.paymentTermName ?? '',
    'issuer.legal_name': view.issuer.legalName,
    'issuer.address': addressParts(printable(view.issuer)).join(', '),
    'issuer.tax_number': profile.panVatNo ?? view.issuer.panVatNo ?? '',
    'issuer.signatory_name': profile.signatoryName ?? '',
    'issuer.signatory_title': profile.signatoryTitle ?? '',
  };
  return values;
}
