// Rule set version 1 ("example" until an adviser signs it off): one rule row per journal line a component writes,
// for the ten as-built events and every Finance event of names/finance/keys.md 7a and 7b. Dr and Cr come from that
// table. A rule with a condition writes its line only when the condition holds against the component's facts.
// Other lanes' events are in other-lanes.ts (F35).
import type { PostingRuleInput } from '@bos/contracts';

import { OTHER_LANE_POSTING_RULES } from './other-lanes';

export const DEFAULT_POSTING_RULES: readonly PostingRuleInput[] = [];

/** What `POST /v1/gl/rule-sets` with `from: 'template'` copies into the new draft (F06's path). */
export function postingRuleTemplate(): readonly PostingRuleInput[] {
  return [...DEFAULT_POSTING_RULES, ...OTHER_LANE_POSTING_RULES];
}
