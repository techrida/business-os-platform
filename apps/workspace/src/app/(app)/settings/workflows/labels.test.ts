import { describe, expect, it } from 'vitest';

import { documentTypeLabel } from '@/app/(app)/inbox/inbox-params';

import { roleLabel, workflowTypeLabel } from './labels';

describe('labels', () => {
  it.each([
    ['pmo role', () => roleLabel('pmo'), 'PMO'],
    ['operations_head role', () => roleLabel('operations_head'), 'Operations Head'],
    ['hr role', () => roleLabel('hr'), 'HR'],
    ['an unknown role', () => roleLabel('new_role'), 'New role'],
    [
      'a type the Inbox knows',
      () => workflowTypeLabel('purchase_request'),
      documentTypeLabel('purchase_request'),
    ],
    [
      'a type the Inbox does not know',
      () => workflowTypeLabel('zz_new_doc_type'),
      'Zz new doc type',
    ],
  ])('names roles and document types in plain words: %s', (_name, call, expected) => {
    expect(call()).toBe(expected);
  });
});
