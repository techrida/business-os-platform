import type { ApprovalRequestDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(app)/inbox/[id]/decision-form', () => ({
  DecisionForm: (p: { requestId: string; documentNumber: string; version: number }) => (
    <div data-decision={p.requestId} data-number={p.documentNumber} data-version={p.version} />
  ),
}));
vi.mock('server-only', () => ({}));

import { documentNumberText } from '@/lib/kernel-format';

import { RecordApprovalPanel, type RecordApprovalPanelProps } from './record-approval-panel';

const ADA = '11111111-1111-4111-8111-111111111111';
const BEN = '22222222-2222-4222-8222-222222222222';

function request(over: Partial<ApprovalRequestDto> = {}): ApprovalRequestDto {
  return {
    requestId: 'r-1',
    documentType: 'purchase_request',
    documentId: 'd-1',
    documentNumber: 'PR-2026-0001',
    status: 'pending',
    blockReason: null,
    currentSeq: 1,
    version: 3,
    requesterUserId: ADA,
    snapshot: {},
    steps: [
      {
        seq: 1,
        kind: 'role',
        roleKey: 'accountant',
        groupId: null,
        userId: null,
        reason: 'Accounts check',
        status: 'active',
        activatedAt: '2026-11-20T06:00:00.000Z',
        decidedBy: null,
        decidedOnBehalfOf: null,
      },
      {
        seq: 2,
        kind: 'user',
        roleKey: null,
        groupId: null,
        userId: BEN,
        reason: 'Founder signs',
        status: 'waiting',
        activatedAt: null,
        decidedBy: null,
        decidedOnBehalfOf: null,
      },
    ],
    actions: [
      {
        action: 'submit',
        actorUserId: ADA,
        onBehalfOfUserId: null,
        comment: null,
        createdAt: '2026-11-20T06:00:00.000Z',
      },
    ],
    people: [
      { userId: ADA, name: 'Ada Ledger' },
      { userId: BEN, name: 'Ben Signwell' },
    ],
    submittedAt: '2026-11-20T06:00:00.000Z',
    decidedAt: null,
    ...over,
  };
}

const render = (props: RecordApprovalPanelProps) =>
  renderToStaticMarkup(<RecordApprovalPanel {...props} />);
const decideProps = { idempotencyKey: 'k-1', reloadHref: '/procurement/requests/x' };

describe("RecordApprovalPanel shows the route, who it waits on, who acted, and the buttons only on the reader's turn", () => {
  it('(a) says a record was never submitted', () => {
    const html = render({ approval: null, canDecide: false });
    expect(html).toMatch(/>Approval<\/h2>/);
    expect(html).toContain('Not submitted for approval yet.');
  });

  it('(b) says a failed read failed', () => {
    const html = render({ approval: 'failed', canDecide: false });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Approval details could not be loaded.');
  });

  it('(c) shows the route, who it waits on and who acted', () => {
    const html = render({ approval: request(), canDecide: false });
    expect(html).toContain(
      'Waiting for a decision: step 1 of 2, an eligible approver with the accountant role.',
    );
    expect(html).toContain('Approval steps');
    expect(html).toContain('Accounts check');
    expect(html).toContain('Who acted');
    expect(html).toContain('by Ada Ledger');
  });

  it("(d) shows the decision form on the reader's turn", () => {
    const html = render({ approval: request(), canDecide: true, ...decideProps });
    expect(html).toContain('data-decision="r-1"');
    expect(html).toContain(`data-number="${documentNumberText('PR-2026-0001')}"`);
    expect(html).toContain('data-version="3"');
  });

  it('(e) shows no form when it is not the reader turn', () => {
    const html = render({ approval: request(), canDecide: false, ...decideProps });
    expect(html).not.toContain('data-decision');
  });

  it('(f) shows no form on a decided request, and says when it was decided', () => {
    const html = render({
      approval: request({ status: 'approved', decidedAt: '2026-11-21T06:00:00.000Z' }),
      canDecide: true,
      ...decideProps,
    });
    expect(html).not.toContain('data-decision');
    expect(html).toMatch(/<p[^>]*>Approved on /);
  });

  it('(g) shows no form without an idempotency key', () => {
    const html = render({
      approval: request(),
      canDecide: true,
      reloadHref: '/procurement/requests/x',
    });
    expect(html).not.toContain('data-decision');
  });

  it('(h) says when no steps were planned', () => {
    const html = render({ approval: request({ steps: [] }), canDecide: false });
    expect(html).toContain('No approval steps were planned.');
  });

  it('(i) takes another heading', () => {
    const html = render({ approval: null, canDecide: false, title: 'Budget approval' });
    expect(html).toContain('Budget approval');
    expect(html).not.toMatch(/>Approval</);
  });
});
