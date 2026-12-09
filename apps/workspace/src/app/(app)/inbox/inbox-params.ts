import { DEFAULT_ROWS, ROWS_OPTIONS } from '@bos/contracts/constants';

import { ALL_INBOX_TYPES } from '@/lib/registry/assemble';

/** Same shape the API accepts for `documentType`; the page never sends anything else. */
export const DOCUMENT_TYPE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

export const INBOX_LIST = {
  multi: { documentType: DOCUMENT_TYPE_PATTERN },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

/** Types that reach an approver, from the lane registries; a type missing here still filters, it just shows its raw key. */
export const DOCUMENT_TYPE_OPTIONS: readonly { value: string; label: string }[] =
  ALL_INBOX_TYPES.map(({ documentType, label }) => ({ value: documentType, label }));

export function documentTypeLabel(value: string): string {
  return DOCUMENT_TYPE_OPTIONS.find((option) => option.value === value)?.label ?? value;
}
