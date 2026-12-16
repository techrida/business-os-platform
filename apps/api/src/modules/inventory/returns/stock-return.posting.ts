// Posting event of a received customer return (P7 unit S34; names/supply/api.md section 5 event 6).
import type { PostingEventV2 } from '@bos/contracts';

export interface CustomerReturnPostingInput {
  returnId: string;
  number: string;
  receivedOn: string;
  customerPartyId: string;
  projectId: string | null;
  lines: readonly { valueNpr: string; categoryId: string }[];
}
/** Event 6 of names/supply/api.md section 5; null when every value is zero. */
export function buildCustomerReturnPostingEvent(
  input: CustomerReturnPostingInput,
): PostingEventV2 | null {
  void input;
  throw new Error('not implemented');
}
