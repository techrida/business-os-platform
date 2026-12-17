import { isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireSection: vi.fn(),
  getPermissionCheck: vi.fn(),
  listRuleSets: vi.fn(),
  getRuleSet: vi.fn(),
  listGlAccounts: vi.fn(),
  listPostingEvents: vi.fn(),
  previewPosting: vi.fn(),
  loadRecordApproval: vi.fn(),
  grants: ['gl.rules.write', 'gl.account.read'] as string[],
}));

vi.mock('../guard', () => ({ requireSection: mocks.requireSection }));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: mocks.getPermissionCheck,
}));
vi.mock('@/lib/api-gl-rules', () => ({
  listRuleSets: mocks.listRuleSets,
  getRuleSet: mocks.getRuleSet,
  listPostingEvents: mocks.listPostingEvents,
  previewPosting: mocks.previewPosting,
}));
vi.mock('@/lib/api-gl', () => ({ listGlAccounts: mocks.listGlAccounts }));
vi.mock('@/lib/record-approval.server', () => ({ loadRecordApproval: mocks.loadRecordApproval }));
vi.mock('@/components/ui/page', () => ({
  Page: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  PageHeader: ({ title, actions }: { title: ReactNode; actions?: ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
}));
vi.mock('../_components/back-link', () => ({ BackToSettings: () => null }));
vi.mock('./create-draft-button', () => ({
  CreateDraftButton: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock('./submit-rule-set-dialog', () => ({
  SubmitRuleSetDialog: () => <button>Submit for approval</button>,
}));
vi.mock('./event-type-filter', () => ({
  EventTypeFilter: () => <div>Kind of document</div>,
}));
vi.mock('./rule-editor', () => ({
  RuleEditor: () => <button>Save rules</button>,
}));
vi.mock('@/components/ui/record-approval-panel', () => ({
  RecordApprovalPanel: ({ title }: { title: string }) => (
    <section>
      <h2>{title}</h2>
    </section>
  ),
}));
vi.mock('@/components/ui/filter-bar', () => ({
  FilterBar: ({ children }: { children?: ReactNode }) => (
    <div>
      {children}
      <label>Document number</label>
    </div>
  ),
}));

const { default: PostingRulesPage } = await import('./page');

const ID = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const CREATED = '2026-12-15T00:00:00.000Z';
const session = { id: 'session' };

function set(status: 'active' | 'draft' | 'pending_approval', version: number, id = ID) {
  return {
    id,
    version,
    status,
    effectiveFrom: status === 'active' ? '2026-01-01' : null,
    isExample: false,
    signoffId: null,
    approvalRequestId: status === 'pending_approval' ? DOC : null,
    createdBy: ID,
    submittedAt: null,
    activatedAt: null,
    retiredAt: null,
    rowVersion: 1,
    createdAt: CREATED,
    updatedAt: CREATED,
    ruleCount: 6,
  };
}

const active = set('active', 1);
const draft = set('draft', 2, DOC);
const pending = set('pending_approval', 3, '33333333-3333-4333-8333-333333333333');
const rules = [
  ['goods_net', 1, 'revenue_goods'],
  ['services_net', 1, 'revenue_services'],
  ['vat', 1, 'vat_output'],
  ['vat', 2, 'vat_output'],
  ['vat', 3, 'vat_settlement'],
  ['vat', 4, 'vat_settlement'],
].map(([componentKey, lineNo, roleKey], index) => ({
  id: `${index + 1}1111111-1111-4111-8111-111111111111`,
  ruleSetId: ID,
  eventType: 'invoice_issued',
  componentKey,
  lineNo: Number(lineNo),
  side: 'credit',
  accountSource: 'role',
  roleKey,
  linkPurpose: null,
  glAccountId: null,
  condition: null,
  carryDimensions: [],
  memoTemplate: null,
  createdAt: CREATED,
  updatedAt: CREATED,
}));
const detail = { ...active, rules };
const draftDetail = {
  ...draft,
  rules: rules.map((rule) => ({ ...rule, ruleSetId: draft.id })),
};
const pick = {
  id: DOC,
  eventType: 'invoice_issued',
  sourceType: 'tax_invoice',
  sourceId: DOC,
  documentNumber: 'INV-001',
  accountingDate: '2026-08-17',
  createdAt: CREATED,
};
const okPreview = {
  ok: true,
  lines: [
    {
      lineNo: 1,
      accountId: ID,
      accountCode: '2100',
      accountName: 'Output VAT',
      side: 'credit',
      amountNpr: '1000.00',
      componentKey: 'vat',
    },
    {
      lineNo: 2,
      accountId: DOC,
      accountCode: '2200',
      accountName: 'VAT payable',
      side: 'debit',
      amountNpr: '130.00',
      componentKey: 'vat',
    },
  ],
  totalNpr: '1130.00',
};

async function render(search: { set?: string; event?: string; q?: string; doc?: string } = {}) {
  return renderToStaticMarkup(await PostingRulesPage({ searchParams: Promise.resolve(search) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.grants = ['gl.rules.write', 'gl.account.read'];
  mocks.requireSection.mockResolvedValue(session);
  mocks.getPermissionCheck.mockImplementation(() =>
    Promise.resolve((permission: string) => mocks.grants.includes(permission)),
  );
  mocks.getRuleSet.mockResolvedValue(detail);
  mocks.listGlAccounts.mockResolvedValue([]);
  mocks.listPostingEvents.mockResolvedValue([]);
  mocks.previewPosting.mockResolvedValue(okPreview);
  mocks.loadRecordApproval.mockResolvedValue({ approval: null, canDecide: false });
});

describe('posting rules page', () => {
  it("shows the active set's rules and the Edit draft button to a rules editor", async () => {
    mocks.listRuleSets.mockResolvedValue([active]);
    const html = await render();
    expect(html).toContain('Posting rules');
    expect(html).toContain('Set 1');
    expect(html).toContain('Active');
    expect(html).toContain('Role: VAT on sales');
    expect(html).toContain('Edit draft');
    expect(html).not.toContain('Submit for approval');
    expect(html).toContain('No documents of this kind yet');
  });

  it('previews the selected stored document against the shown set', async () => {
    mocks.listRuleSets.mockResolvedValue([active]);
    mocks.listPostingEvents.mockResolvedValue([pick]);
    mocks.previewPosting.mockResolvedValueOnce(okPreview).mockResolvedValueOnce({
      ok: false,
      code: 'NO_ACCOUNT',
      detail: {},
      reason: 'The account role vat_output has no account on that date',
    });

    const html = await render({ doc: DOC });
    expect(mocks.previewPosting).toHaveBeenCalledWith(
      session,
      { postingEventId: DOC, ruleSetId: ID },
      expect.any(String),
    );
    expect(html).toContain('Journal preview');
    expect(html).toContain('2100 Output VAT');
    expect(html).toContain('Total');

    const refused = await render({ doc: DOC });
    expect(refused).toContain('This document would not post');
    expect(refused).toContain('The account role vat_output has no account on that date');
  });

  it('a set waiting for approval shows its approval panel and has no editor', async () => {
    mocks.listRuleSets.mockResolvedValue([pending, active]);
    const html = await render({ set: pending.id });
    expect(mocks.loadRecordApproval).toHaveBeenCalledWith(session, DOC);
    expect(html).toContain('Approval');
    expect(html).not.toContain('Save rules');
    expect(html).not.toContain('Edit draft');
  });

  it('shows the create-first state and keeps a read-only draft out of the editor', async () => {
    mocks.listRuleSets.mockResolvedValueOnce([]);
    const empty = await render();
    expect(empty).toContain('No posting rules yet');
    expect(empty).toContain('Create from default rules');

    mocks.listRuleSets.mockResolvedValueOnce([draft]);
    mocks.grants = ['gl.account.read'];
    mocks.getRuleSet.mockResolvedValueOnce(draftDetail);
    const readOnly = await render({ set: draft.id, event: 'invoice_issued' });
    expect(readOnly).toContain('Rules of this kind of document');
    expect(readOnly).not.toContain('Save rules');
    expect(readOnly).not.toContain('Submit for approval');
  });

  it('keys RuleEditor by rule set and event type so switching document kind resets rows', async () => {
    mocks.listRuleSets.mockResolvedValue([draft]);
    mocks.getRuleSet.mockResolvedValue(draftDetail);

    const findRuleEditorKey = (node: unknown): string | null => {
      if (!isValidElement<{ children?: ReactNode; eventType?: string }>(node)) return null;
      if (node.props.eventType !== undefined) return node.key;
      const children = node.props.children;
      if (Array.isArray(children)) {
        for (const child of children) {
          const found = findRuleEditorKey(child);
          if (found !== null) return found;
        }
        return null;
      }
      return findRuleEditorKey(children);
    };

    const invoiceTree = await PostingRulesPage({
      searchParams: Promise.resolve({ set: draft.id, event: 'invoice_issued' }),
    });
    const creditTree = await PostingRulesPage({
      searchParams: Promise.resolve({ set: draft.id, event: 'credit_note_issued' }),
    });

    expect(findRuleEditorKey(invoiceTree)).toBe(`${draft.id}:invoice_issued`);
    expect(findRuleEditorKey(creditTree)).toBe(`${draft.id}:credit_note_issued`);
  });
});
