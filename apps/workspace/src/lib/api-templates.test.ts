import type { DocumentTemplateDto } from '@bos/contracts';
import {
  DEFAULT_QUOTATION_TEMPLATE_BLOCKS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
} from '@bos/contracts';
import { beforeEach, expect, it, vi } from 'vitest';

import type { Session } from './session';

vi.mock('server-only', () => ({}));
const apiFetch = vi.fn<(session: unknown, path: string, init?: RequestInit) => Promise<Response>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: (session: unknown, path: string, init?: RequestInit) => apiFetch(session, path, init),
}));

const { listDocumentTemplates, documentTemplateAction, discardDocumentTemplate } =
  await import('./api-templates');

const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const id = '11111111-1111-4111-8111-111111111111';
const dto: DocumentTemplateDto = {
  id,
  documentType: 'quotation',
  contractType: null,
  name: 'Standard quotation',
  status: 'published',
  layout: 'banded',
  blocks: [...DEFAULT_QUOTATION_TEMPLATE_BLOCKS],
  signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  isDefault: true,
  copiedFromId: null,
  publishedAt: '2026-12-01T00:00:00.000Z',
  publishedByName: 'Founder',
  retiredAt: null,
  wordingConfirmedAt: null,
  wordingConfirmedByName: null,
  version: 3,
  updatedAt: '2026-12-01T00:00:00.000Z',
};
const json = (body: unknown) => Promise.resolve(Response.json(body));

beforeEach(() => apiFetch.mockReset());

it('lists published quotation templates with the query in order', async () => {
  apiFetch.mockImplementation(() => json([dto]));
  const result = await listDocumentTemplates(session, {
    status: 'published',
    documentType: 'quotation',
  });
  expect(apiFetch).toHaveBeenCalledWith(
    session,
    '/v1/document-templates?documentType=quotation&status=published',
    undefined,
  );
  expect(result).toEqual([dto]);
});

it('keeps the step inside one path segment', async () => {
  apiFetch.mockImplementation(() => json(dto));
  const fromCaller: string = '../../admin';
  await documentTemplateAction(session, id, fromCaller as 'publish', 3);
  expect(apiFetch.mock.calls[0]?.[1]).toBe(`/v1/document-templates/${id}/..%2F..%2Fadmin`);
});

it('posts each step with the expected version', async () => {
  apiFetch.mockImplementation(() => json(dto));
  await expect(documentTemplateAction(session, id, 'set-default', 3)).resolves.toEqual(dto);
  const [, path, init] = apiFetch.mock.calls[0]!;
  expect(path).toBe(`/v1/document-templates/${id}/set-default`);
  expect(init?.method).toBe('POST');
  expect(init?.body).toBe('{"expectedVersion":3}');

  apiFetch.mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })));
  await expect(discardDocumentTemplate(session, id, 3)).resolves.toBeUndefined();
  expect(apiFetch.mock.calls[1]?.[1]).toBe(`/v1/document-templates/${id}/discard`);
});
