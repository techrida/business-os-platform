// What differs between two revisions of one quotation (C33). Pure: no I/O, no clock. The service feeds it the
// two version DTOs the API already serves (cost figures present only when the caller may read them), so a field
// the viewer may not see is absent from both sides and never appears in the answer.
import type {
  CompareField,
  QuotationCompareDto,
  QuotationVersionDto,
} from '@bos/contracts';

/** Display name of a payment term id; an id missing from the map shows as `Inactive payment term`. */
export type PaymentTermNames = ReadonlyMap<string, string>;

/** What differs between two versions of one quotation. Pure: no I/O, no clock. */
export function compareVersions(
  _from: QuotationVersionDto,
  _to: QuotationVersionDto,
  _paymentTermNames: PaymentTermNames,
): QuotationCompareDto {
  throw new Error('not implemented');
}

/** One compared field: `same` when equal, `added` when only `to` has a value, `removed` when only `from` has one, else `changed`. */
export function compareField(
  _key: string,
  _label: string,
  _from: string | null,
  _to: string | null,
): CompareField {
  throw new Error('not implemented');
}
