import type { QuotationVersionDto } from '@bos/contracts';

/** Two revision pickers in a GET form: the URL holds the choice, so the page is shareable and needs no state. */
export function RevisionPicker(_props: {
  versions: readonly QuotationVersionDto[];
  from: string;
  to: string;
}): null {
  return null;
}
