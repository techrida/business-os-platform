import { CHECKLIST_ITEM_KEYS, type ChecklistItem } from '@bos/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { canApprove } from '@/components/p2/customers/format';
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('./item-actions', () => ({ itemAction: vi.fn(), removeLooseAction: vi.fn() }));
import { ItemReview } from './item-review';

const REQUIRED_KEYS = [
  'registration_certificate',
  'pan_vat_certificate',
  'authorised_signatory_id',
] as const;

it('offers row decisions for provided evidence while final customer approval stays blocked', () => {
  const checklist: ChecklistItem[] = CHECKLIST_ITEM_KEYS.map((key) => {
    const required = (REQUIRED_KEYS as readonly string[]).includes(key);
    return required
      ? { key, required, status: 'provided', documentId: key, expiresOn: null }
      : { key, required, status: 'missing', documentId: null, expiresOn: null };
  });
  const c = {
    status: 'submitted' as const,
    reviewPolicy: 'document_review_v1' as const,
    checklist,
  };
  const files = new Map(
    checklist.filter((i) => i.required).map((i) => [i.documentId!, { status: 'clean' as const }]),
  );
  expect(canApprove(c, files)).toBe(false);
  const html = renderToStaticMarkup(
    createElement(ItemReview, {
      caseId: '11111111-1111-4111-8111-111111111111',
      itemKey: 'pan_vat_certificate',
      label: 'PAN certificate',
      version: 4,
      canApprove: true,
    }),
  );
  expect(html).toContain('aria-label="Approve PAN certificate"');
  expect(html).toContain('aria-label="Reject PAN certificate"');
});
