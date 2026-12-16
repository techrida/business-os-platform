// Posting event of a dispatched vendor return (P7 unit S35; names/supply/api.md section 5 event 7).
import type { PostingEventV2 } from '@bos/contracts';

export interface VendorReturnPostingInput {
  returnId: string;
  number: string;
  dispatchedOn: string;
  vendorId: string;
  projectId: string | null;
  lines: readonly { unbilledNpr: string; billedNpr: string; categoryId: string }[];
}
/** Event 7 of names/supply/api.md section 5; null when every amount is zero. */
export function buildVendorReturnPostingEvent(input: VendorReturnPostingInput): PostingEventV2 | null {
  void input;
  throw new Error('not implemented');
}
