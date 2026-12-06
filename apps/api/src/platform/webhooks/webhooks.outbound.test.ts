// The signed post (unit X-S04): guarded, signed over the exact body, and judged by the receiver's answer.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/webhooks/webhooks.outbound.test.ts
import { describe, expect, it, vi } from 'vitest';

import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import { OutboundCallError, type PinnedAnswer } from '../net/pinned-https';
import { postSigned, type WebhookOutbound } from './webhooks.outbound';
import { verifyWebhookSignature } from './webhooks.signer';

const SECRET = '0123456789abcdef'.repeat(4);
const URL_TEXT = 'https://receiver.example/hooks';
const ID = '00000000-0000-4000-8000-000000000001';
const B = '{"id":"00000000-0000-4000-8000-000000000002","type":"approval.decided"}';
const TARGET = { hostname: 'receiver.example', address: '93.184.216.34' };

function fakeOutbound(
  answer: () => Promise<PinnedAnswer> = () => Promise.resolve({ status: 204, bodyText: '' }),
) {
  const guard = vi.fn(() => Promise.resolve(TARGET));
  const post = vi.fn(answer);
  const outbound: WebhookOutbound = { guard, post };
  return { guard, post, outbound };
}

const input = {
  url: URL_TEXT,
  secret: SECRET,
  body: B,
  eventType: 'approval.decided',
  deliveryId: ID,
  nowSeconds: 1767225600,
};

describe('postSigned', () => {
  it('O1 guards, signs and posts the exact body', async () => {
    const { guard, post, outbound } = fakeOutbound();
    const outcome = await postSigned(outbound, input);
    expect(guard).toHaveBeenCalledWith(URL_TEXT);
    expect(post).toHaveBeenCalledTimes(1);
    const [target, url, body, timeout, headers] = post.mock.calls[0] as unknown as [
      unknown,
      URL,
      string,
      number,
      Record<string, string>,
    ];
    expect(target).toEqual(TARGET);
    expect(url).toBeInstanceOf(URL);
    expect(url.href).toBe(URL_TEXT);
    expect(body).toBe(B);
    expect(timeout).toBe(10_000);
    expect(Object.keys(headers).sort()).toEqual(
      ['X-BOS-Delivery', 'X-BOS-Event', 'X-BOS-Signature'].sort(),
    );
    expect(headers['X-BOS-Event']).toBe('approval.decided');
    expect(headers['X-BOS-Delivery']).toBe(ID);
    expect(verifyWebhookSignature(SECRET, headers['X-BOS-Signature'] ?? '', B, 1767225600)).toBe(
      true,
    );
    expect(outcome).toMatchObject({ ok: true, responseStatus: 204 });
  });

  it('O2 a status outside 200 to 299 is a failure with the answer text', async () => {
    const { outbound } = fakeOutbound(() => Promise.resolve({ status: 500, bodyText: 'nope' }));
    await expect(postSigned(outbound, input)).resolves.toMatchObject({
      ok: false,
      responseStatus: 500,
      error: 'Receiver answered 500: nope',
    });
  });

  it('O3 a refused address is never posted', async () => {
    const { guard, post, outbound } = fakeOutbound();
    guard.mockRejectedValueOnce(
      new OutboundUrlRefusedError(
        'outbound URL refused: the host resolves to a non-public address',
      ),
    );
    await expect(postSigned(outbound, input)).resolves.toMatchObject({
      ok: false,
      responseStatus: null,
      error: 'outbound URL refused: the host resolves to a non-public address',
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('O4 a timeout is a failure', async () => {
    const { outbound } = fakeOutbound(() =>
      Promise.reject(new OutboundCallError('outbound call timed out')),
    );
    await expect(postSigned(outbound, input)).resolves.toMatchObject({
      ok: false,
      responseStatus: null,
      error: 'outbound call timed out',
    });
  });
});
