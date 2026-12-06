import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: ['procurement'], accessToken: 'tok' }),
}));
const client = vi.hoisted(() => ({
  getPoAcknowledgement: vi.fn(),
  recordPoAcknowledgement: vi.fn(),
}));
vi.mock('@/lib/api-po-acknowledgement', () => client);
// The dialog is a client component (router hooks); the panel test only needs to know it is mounted.
vi.mock('./record-acknowledgement-dialog', () => ({
  RecordAcknowledgementDialog: ({ versionNo }: { versionNo: number }) => (
    <button type="button" data-version={versionNo}>
      Record acknowledgement
    </button>
  ),
}));

const { PoAcknowledgementPanel } = await import('./po-acknowledgement-panel');
const { recordAcknowledgementAction } = await import('./record-acknowledgement-action');

const PO = '11111111-1111-4111-8111-111111111111';
const DOC = '33333333-3333-4333-8333-333333333333';

const view = {
  versionNo: 2,
  state: 'awaiting' as const,
  promisedOn: null,
  note: null,
  acknowledgedAt: null,
  acknowledgedByName: null,
  recordedByStaffName: null,
  evidenceDocumentId: null,
  reminderSentAt: null,
};

const render = async (
  can: (permission: string) => boolean,
  answerable = true,
): Promise<string> =>
  renderToStaticMarkup(await PoAcknowledgementPanel({ purchaseOrderId: PO, can, answerable }));

beforeEach(() => {
  client.getPoAcknowledgement.mockReset();
  client.recordPoAcknowledgement.mockReset();
});

describe('PoAcknowledgementPanel', () => {
  it('W1 shows who acknowledged which version and when', async () => {
    client.getPoAcknowledgement.mockResolvedValue({
      ...view,
      state: 'acknowledged',
      acknowledgedAt: '2026-11-10T06:00:00.000Z',
      acknowledgedByName: 'Sita Seller',
    });
    const html = await render(() => true);
    expect(html).toContain('Vendor acknowledgement');
    expect(html).toContain('Acknowledged v2 by Sita Seller on');
    expect(html).not.toContain('Record acknowledgement');
  });

  it('W2 shows awaiting with the record button only for issuers', async () => {
    client.getPoAcknowledgement.mockResolvedValue(view);
    const issuer = await render((p) => p === 'procurement.po.issue');
    expect(issuer).toContain('Awaiting acknowledgement');
    expect(issuer).toContain('Record acknowledgement');
    const reader = await render(() => false);
    expect(reader).toContain('Awaiting acknowledgement');
    expect(reader).not.toContain('Record acknowledgement');
    // A closed or cancelled order no longer takes an answer: no button, even for an issuer.
    const closed = await render((p) => p === 'procurement.po.issue', false);
    expect(closed).toContain('Awaiting acknowledgement');
    expect(closed).not.toContain('Record acknowledgement');
  });

  it('W3 shows cannot fulfil with the note', async () => {
    client.getPoAcknowledgement.mockResolvedValue({
      ...view,
      state: 'cannot_fulfil',
      note: 'No stock',
      acknowledgedAt: '2026-11-10T06:00:00.000Z',
      acknowledgedByName: 'Sita Seller',
    });
    expect(await render(() => true)).toContain('Cannot fulfil: No stock');
  });
});

describe('recordAcknowledgementAction', () => {
  it('W4 the action refuses a missing proof without calling the API', async () => {
    const form = new FormData();
    form.set('purchaseOrderId', PO);
    form.set('versionNo', '2');
    form.set('decision', 'acknowledged');
    form.set('idempotencyKey', DOC);
    form.set('evidenceDocumentId', '');
    const state = await recordAcknowledgementAction({ key: DOC }, form);
    expect(state.fieldErrors?.evidenceDocumentId).toBe("Add the proof of the vendor's answer.");
    expect(client.recordPoAcknowledgement).not.toHaveBeenCalled();
  });
});
