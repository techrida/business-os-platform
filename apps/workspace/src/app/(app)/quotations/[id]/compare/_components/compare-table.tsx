import type { QuotationCompareDto } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';

/** What differs between two revisions, one panel per part; only changed lines and fields are listed. */
export function CompareTable(_props: {
  result: QuotationCompareDto;
  fromCurrency: string;
  toCurrency: string;
  numberSystems: NumberSystems;
}): null {
  return null;
}
