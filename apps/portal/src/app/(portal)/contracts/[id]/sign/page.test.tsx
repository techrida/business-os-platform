import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getPortalContract: vi.fn(),
  recordPortalContractViewed: vi.fn(),
  notFound: vi.fn(),
  redirect: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/session', () => ({ getSession: mocks.getSession }));
vi.mock('@/lib/api.contracts', () => ({
  getPortalContract: mocks.getPortalContract,
  recordPortalContractViewed: mocks.recordPortalContractViewed,
}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/components/ui/document-viewer', () => ({
  ViewDocument: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock('./_components/sign-form', () => ({ SignForm: () => <div>Sign form</div> }));
vi.mock('./_components/decline-dialog', () => ({ DeclineDialog: () => <button>Decline</button> }));

const { default: SignContractPage } = await import('./page');
const ID = '00000000-0000-4000-8000-000000000001';
const session: Session = {
  id: 'A'.repeat(43),
  sub: 'customer-admin',
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'customer',
  partyId: '00000000-0000-4000-8000-000000000003',
  roles: ['customer_admin'],
  accessToken: 'test-token',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};
const contract = {
  id: ID,
  number: 'CON-1',
  title: 'Confidentiality agreement',
  contractType: 'nda',
  state: 'awaiting_signature',
  sentAt: null,
  signedAt: null,
  effectiveTo: null,
  documentSha256: 'a'.repeat(64),
  expiresAt: null,
  signers: [
    {
      id: ID,
      seq: 1,
      party: 'customer',
      name: 'Dev Customer Admin',
      title: null,
      emailMasked: 'c***@dev.bos.test',
      status: 'pending',
      method: null,
      signedAt: null,
      declineReason: null,
      isCaller: true,
    },
  ],
  canSign: true,
  canDecline: true,
  consentText: 'I have read and agree to this contract',
  consentTextVersion: '2026-12',
  signerName: 'Dev Customer Admin',
  signerTitle: null,
  companyName: 'Techrida Pvt. Ltd.',
};

beforeEach(() => {
  mocks.getSession.mockResolvedValue(session);
  mocks.getPortalContract.mockResolvedValue(contract);
  mocks.recordPortalContractViewed.mockResolvedValue(undefined);
  mocks.notFound.mockImplementation(() => {
    throw new Error('not found');
  });
  mocks.redirect.mockImplementation((href: string) => {
    throw new Error('redirect ' + href);
  });
});

it('loads a contract as a read, then records the first view using the dedicated POST client', async () => {
  const markup = renderToStaticMarkup(
    await SignContractPage({ params: Promise.resolve({ id: ID }) }),
  );
  expect(markup).toContain('Sign contract CON-1');
  expect(markup).toContain('Signing as Dev Customer Admin, Techrida Pvt. Ltd.');
  expect(markup).toContain('Sign form');
  expect(mocks.getPortalContract).toHaveBeenCalledWith(session, ID);
  expect(mocks.recordPortalContractViewed).toHaveBeenCalledWith(session, ID);
});

it('hides a foreign contract behind the not-found boundary', async () => {
  mocks.getPortalContract.mockRejectedValue(new ApiError(404, 'not found'));
  await expect(SignContractPage({ params: Promise.resolve({ id: ID }) })).rejects.toThrow(
    'not found',
  );
  expect(mocks.notFound).toHaveBeenCalledOnce();
  expect(mocks.recordPortalContractViewed).not.toHaveBeenCalled();
});
