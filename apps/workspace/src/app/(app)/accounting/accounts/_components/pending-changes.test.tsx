import type { ApprovalRequestDto, GlConfigChangeDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/app/(app)/inbox/[id]/decision-form', () => ({
  DecisionForm: () => <button>Approve</button>,
}));
vi.mock('./withdraw-button', () => ({ WithdrawButton: () => null }));

import { PendingChanges } from './pending-changes';

it('shows readable account and owner labels beside the approval decision', () => {
  const account = '11111111-1111-4111-8111-111111111111';
  const owner = '22222222-2222-4222-8222-222222222222';
  const requester = '33333333-3333-4333-8333-333333333333';
  const time = '2026-11-20T06:00:00.000Z';
  const change: GlConfigChangeDto = {
    id: '44444444-4444-4444-8444-444444444444',
    kind: 'links_set',
    summary: 'Set 1 account link',
    payload: {
      kind: 'links_set',
      body: {
        links: [
          {
            ownerType: 'expense_account',
            ownerId: owner,
            purpose: 'expense',
            glAccountId: account,
          },
        ],
      },
    },
    status: 'pending_approval',
    approvalRequestId: '55555555-5555-4555-8555-555555555555',
    requestedBy: requester,
    requestedByName: 'Ada Ledger',
    appliedAt: null,
    version: 1,
    createdAt: time,
    updatedAt: time,
  };
  const approval: ApprovalRequestDto = {
    requestId: change.approvalRequestId!,
    documentType: 'gl_config_change',
    documentId: change.id,
    documentNumber: 'GL-1',
    status: 'pending',
    blockReason: null,
    currentSeq: 1,
    version: 1,
    requesterUserId: requester,
    snapshot: { kind: change.kind, summary: change.summary, payload: change.payload },
    references: [
      { id: account, name: '6100 Travel expense' },
      { id: owner, name: 'TRV Travel' },
    ],
    steps: [],
    actions: [],
    submittedAt: time,
    decidedAt: null,
  };
  const html = renderToStaticMarkup(
    <PendingChanges
      changes={[change]}
      selectedId={change.id}
      approval={{ approval, canDecide: true }}
      canWrite={false}
    />,
  );
  expect(html).toContain('Proposed change');
  expect(html).toContain('6100 Travel expense');
  expect(html).toContain('TRV Travel');
  expect(html).toContain('Approve');
  expect(html).not.toContain(account);
  expect(html).not.toContain(owner);
});
