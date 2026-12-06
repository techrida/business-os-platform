'use client';
// C09 (US-126): the "Non-standard terms" tick and its note under the quotation's terms, with a warning when the server
// found the saved terms different from the customer's agreed terms.
import type { TermsDeviation } from '@bos/contracts';
import type { JSX } from 'react';

export function NonStandardTermsBox(_props: {
  checked: boolean;
  note: string;
  onCheckedChange: (checked: boolean) => void;
  onNoteChange: (note: string) => void;
  /** What the server detected on the saved draft; null when nothing. */
  deviation: TermsDeviation | null;
  noteError?: string | undefined;
  disabled?: boolean | undefined;
}): JSX.Element {
  throw new Error('not implemented');
}
