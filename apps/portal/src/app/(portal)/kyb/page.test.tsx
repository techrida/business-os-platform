import type { PortalKybResponse } from '@bos/contracts';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';

const m = vi.hoisted(() => ({
  session: vi.fn(),
  kyb: vi.fn(),
  grantCheck: vi.fn(),
}));

const DOC = '11111111-1111-4111-8111-111111111111';
const VERSION = '22222222-2222-4222-8222-222222222222';

const view = (over: Partial<PortalKybResponse> = {}): PortalKybResponse => ({
  status: 'submitted',
  checklist: [
    {
      key: 'registration_certificate',
      required: true,
      status: 'provided',
      documentId: DOC,
      expiresOn: null,
      rejectionReason: null,
    },
    {
      key: 'pan_vat_certificate',
      required: true,
      status: 'missing',
      documentId: null,
      expiresOn: null,
      rejectionReason: null,
    },
  ],
  documents: [
    {
      documentId: DOC,
      documentVersionId: VERSION,
      docType: 'registration_certificate',
      filename: 'certificate.pdf',
      uploadedAt: '2026-12-29T08:00:00.000Z',
      status: 'clean',
      reviewStatus: 'provided',
      rejectionReason: null,
    },
  ],
  decisionNote: null,
  ...over,
});

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(path);
  },
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/lib/session', () => ({ getSession: m.session }));
vi.mock('@/lib/api-kyb', () => ({ getPortalKyb: m.kyb }));
vi.mock('@/lib/portal-grants', () => ({ portalGrantCheck: m.grantCheck }));
vi.mock('@/lib/portal-display', () => ({ getPortalDisplay: () => DEFAULT_PORTAL_DISPLAY }));

import KybPage from './page';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  m.session.mockResolvedValue({ orgKind: 'customer', roles: ['customer_admin'] });
  m.grantCheck.mockResolvedValue(() => true);
  m.kyb.mockResolvedValue(view());
});

describe('KYB page', () => {
  it('shows the status badge, checklist, uploaded files and their actions', async () => {
    const html = renderToStaticMarkup((await KybPage()) as ReactElement);
    const content = text(html);
    expect(content).toContain('KYB');
    expect(content).toContain('Verification status');
    expect(content).toContain('Under review');
    expect(content).toContain('Registration certificate');
    expect(content).toContain('PAN / VAT certificate');
    expect(content).toContain('Pending verification');
    expect(content).toContain('certificate.pdf');
    expect(html).toContain(`href="/api/kyb/documents/${DOC}/file"`);
    expect(content).toContain('View / Download');
    expect(content).toContain('Upload');
    expect(content).toContain('Replace');
    expect(html).toContain('data-doc-type="pan_vat_certificate"');
    expect(html).toContain('data-doc-type="registration_certificate"');
  });

  it('shows the exact re-verification notice only when the company is already verified', async () => {
    m.kyb.mockResolvedValue(view({ status: 'approved' }));
    const verified = text(renderToStaticMarkup((await KybPage()) as ReactElement));
    expect(verified).toContain('Verified');
    expect(verified).toContain(
      'Uploading or replacing a document will reset your KYB status to Under review until our team verifies it again.',
    );

    m.kyb.mockResolvedValue(view());
    const submitted = text(renderToStaticMarkup((await KybPage()) as ReactElement));
    expect(submitted).toContain('Under review');
    expect(submitted).not.toContain('Uploading or replacing a document will reset your KYB status');
  });

  it('shows a rejection reason on a rejected document and on the case', async () => {
    m.kyb.mockResolvedValue(
      view({
        status: 'rejected',
        decisionNote: 'Please fix the PAN certificate.',
        checklist: [
          {
            key: 'pan_vat_certificate',
            required: true,
            status: 'rejected',
            documentId: DOC,
            expiresOn: null,
            rejectionReason: 'The PAN number is unreadable.',
          },
        ],
        documents: [
          {
            documentId: DOC,
            documentVersionId: VERSION,
            docType: 'pan_vat_certificate',
            filename: 'pan.pdf',
            uploadedAt: '2026-12-29T08:00:00.000Z',
            status: 'clean',
            reviewStatus: 'rejected',
            rejectionReason: 'The PAN number is unreadable.',
          },
        ],
      }),
    );
    const content = text(renderToStaticMarkup((await KybPage()) as ReactElement));
    expect(content).toContain('Rejected');
    expect(content).toContain('Please fix the PAN certificate.');
    expect(content).toContain('The PAN number is unreadable.');
  });

  it('shows an empty state before any document is uploaded', async () => {
    m.kyb.mockResolvedValue(
      view({
        status: null,
        checklist: [
          {
            key: 'registration_certificate',
            required: true,
            status: 'missing',
            documentId: null,
            expiresOn: null,
            rejectionReason: null,
          },
        ],
        documents: [],
      }),
    );
    const content = text(renderToStaticMarkup((await KybPage()) as ReactElement));
    expect(content).toContain('Not started');
    expect(content).toContain('No documents uploaded yet');
  });

  it.each([
    [null, '/auth/login?returnTo=%2Fkyb'],
    [{ orgKind: 'vendor', roles: ['vendor_user'] }, '/no-access'],
    [{ orgKind: 'customer', roles: ['customer_user'] }, '/no-access'],
  ])('guards the route with %j before loading KYB', async (session, path) => {
    m.session.mockResolvedValue(session);
    await expect(KybPage()).rejects.toThrow(path);
    expect(m.kyb).not.toHaveBeenCalled();
  });

  it('opens for a customer admin only with the portal.users.manage grant when grants are known', async () => {
    m.grantCheck.mockResolvedValue(() => false);
    await expect(KybPage()).rejects.toThrow('/no-access');
    expect(m.kyb).not.toHaveBeenCalled();

    m.grantCheck.mockResolvedValue(null);
    const html = renderToStaticMarkup((await KybPage()) as ReactElement);
    expect(html).toContain('Registration certificate');
  });

  it.each([
    [403, '/no-access'],
    [401, '/auth/login?returnTo=%2Fkyb'],
  ] as const)('redirects for a %s KYB response', async (status, path) => {
    m.kyb.mockRejectedValue(new ApiError(status, 'Refused'));
    await expect(KybPage()).rejects.toThrow(path);
  });
});
