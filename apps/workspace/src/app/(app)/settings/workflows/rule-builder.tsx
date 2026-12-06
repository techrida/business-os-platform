'use client';

import type { ApprovalFact, Condition } from '@bos/contracts';
import type { ReactElement } from 'react';

/**
 * Edits one rule's condition as rows of "fact, comparison, value", with "all of these" / "any of these" groups.
 * `value` must be a condition the builder can show (conditionFits is null); the editor shows any other as text.
 * `onChange` receives the whole new condition every time.
 */
export function RuleBuilder(_props: {
  documentType: string;
  facts: readonly ApprovalFact[];
  value: Condition;
  onChange: (next: Condition) => void;
}): ReactElement {
  throw new Error('not implemented');
}
