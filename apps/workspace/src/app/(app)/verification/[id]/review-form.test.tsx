import { CHECKLIST_ITEM_KEYS, type ChecklistItem } from '@bos/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { approvalProblems, type ApprovalFile } from '@/components/p2/customers/format';

vi.mock('../actions', () => ({ reviewAction: vi.fn() }));
import { ReviewForm } from './review-form';

const REQUIRED_KEYS = [
  'registration_certificate',
  'pan_vat_certificate',
  'authorised_signatory_id',
] as const;

it('renders an enabled approve control from real provided uploads, and visible scan feedback otherwise', () => {
  const checklist: ChecklistItem[] = CHECKLIST_ITEM_KEYS.map((key) => {
    const required = (REQUIRED_KEYS as readonly string[]).includes(key);
    const provided = required || key === 'other';
    return provided
      ? { key, required, status: 'provided', documentId: key, expiresOn: null }
      : { key, required, status: 'missing', documentId: null, expiresOn: null };
  });
  const c = { status: 'submitted' as const, checklist };
  const files = new Map(
    checklist.flatMap((item) =>
      item.documentId ? [[item.documentId, { status: 'clean' as const }]] : [],
    ),
  );
  const render = (problems: string[]) =>
    renderToStaticMarkup(
      createElement(ReviewForm, {
        caseId: '11111111-1111-4111-8111-111111111111',
        version: 3,
        reloadHref: '/verification/test',
        idempotencyKey: '55555555-5555-4555-8555-555555555555',
        canReject: true,
        approvalProblems: problems,
        partyKind: 'customer',
      }),
    );
  expect(render(approvalProblems(c, files))).toMatch(
    /<button(?![^>]*disabled)[^>]*>Approve customer<\/button>/,
  );

  const scanning = new Map<string, ApprovalFile>(files);
  scanning.set('other', { status: 'quarantined' });
  const blocked = render(approvalProblems(c, scanning));
  expect(blocked).toMatch(/<button[^>]*aria-disabled="true"[^>]*>Approve customer<\/button>/);
  expect(blocked).toContain('Other supporting document: the scan is pending.');
  expect(blocked).toMatch(/<button(?![^>]*disabled)[^>]*>Reject<\/button>/);
});

it('names a vendor case as a vendor in the approval copy (DOC-08c)', () => {
  const approveControl = (partyKind: 'customer' | 'vendor') =>
    renderToStaticMarkup(
      createElement(ReviewForm, {
        caseId: '11111111-1111-4111-8111-111111111111',
        version: 3,
        reloadHref: '/verification/test',
        idempotencyKey: '55555555-5555-4555-8555-555555555555',
        canReject: true,
        approvalProblems: [],
        partyKind,
      }),
    );
  expect(approveControl('vendor')).toMatch(
    /<button(?![^>]*disabled)[^>]*>Approve vendor<\/button>/,
  );
  expect(approveControl('vendor')).not.toContain('Approve customer');
  expect(approveControl('customer')).toMatch(
    /<button(?![^>]*disabled)[^>]*>Approve customer<\/button>/,
  );
});
