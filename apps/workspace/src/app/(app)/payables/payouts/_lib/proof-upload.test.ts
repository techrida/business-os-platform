import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

import { uploadPayoutProof } from './proof-upload';

vi.mock('server-only', () => ({}));

const apiFetch = vi.fn();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args) as Promise<Response>,
}));

const DOC = '11111111-1111-4111-8111-111111111111';
const VER = '22222222-2222-4222-8222-222222222222';
const KEY = '33333333-3333-4333-8333-333333333333';

describe('uploadPayoutProof', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('sends the Idempotency-Key with the proof-files POST and returns the document id', async () => {
    apiFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            documentId: DOC,
            versionId: VER,
            uploadPath: `/v1/payouts/proof-files/${DOC}/versions/${VER}/content`,
          }),
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));

    const id = await uploadPayoutProof({} as Session, {
      paymentRequestId: '44444444-4444-4444-8444-444444444444',
      idempotencyKey: KEY,
      filename: 'receipt.pdf',
      mime: 'application/pdf',
      size: 3,
      body: new Blob(['abc']).stream(),
    });

    expect(id).toBe(DOC);
    const [, path, init] = apiFetch.mock.calls[0] as [Session, string, RequestInit];
    expect(path).toBe('/v1/payouts/proof-files');
    expect((init.headers as Record<string, string>)['idempotency-key']).toBe(KEY);
  });
});
