// DiscordSender with an injected guard and transport: no test calls Discord or a DNS server.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/alerts/discord.sender.test.ts
import { describe, expect, it, vi } from 'vitest';

import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import type { PinnedAnswer, PinnedTarget } from '../net/pinned-https';
import {
  DiscordSendError,
  DiscordSender,
  type OutboundGuard,
  type OutboundPost,
} from './discord.sender';

const WEBHOOK = 'https://discord.example/api/webhooks/1/secret-token';
const TARGET: PinnedTarget = { hostname: 'discord.example', address: '93.184.216.34' };

/** The guard and transport answer through functions, so a rejection exists only once it is awaited. */
function sender(
  answer: () => Promise<PinnedAnswer>,
  guarded: () => Promise<PinnedTarget> = () => Promise.resolve(TARGET),
) {
  const guard = vi.fn<OutboundGuard>(guarded);
  const post = vi.fn<OutboundPost>(answer);
  return { guard, post, sender: new DiscordSender({ guard, post }) };
}

describe('DiscordSender', () => {
  it('posts the message to the guarded target', async () => {
    const { post, sender: s } = sender(() => Promise.resolve({ status: 204, bodyText: '' }));
    await s.send(WEBHOOK, { username: 'Business OS', content: 'hi' });
    expect(post).toHaveBeenCalledTimes(1);
    const [target, url, body] = post.mock.calls[0] ?? [];
    expect(target).toEqual(TARGET);
    expect(url).toEqual(new URL(WEBHOOK));
    expect(body).toBe('{"username":"Business OS","content":"hi","allowed_mentions":{"parse":[]}}');
  });

  it('does not post when the guard refuses', async () => {
    const refusal = new OutboundUrlRefusedError('outbound URL refused: not https');
    const { post, sender: s } = sender(
      () => Promise.resolve({ status: 204, bodyText: '' }),
      () => Promise.reject(refusal),
    );
    await expect(s.send(WEBHOOK, { username: 'Business OS', content: 'hi' })).rejects.toBe(refusal);
    expect(post).not.toHaveBeenCalled();
  });

  it('a status outside 200 to 299 is an error without the answer body', async () => {
    const { sender: s } = sender(() =>
      Promise.resolve({ status: 404, bodyText: 'Unknown Webhook secret-token' }),
    );
    const error: unknown = await s
      .send(WEBHOOK, { username: 'Business OS', content: 'hi' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DiscordSendError);
    expect((error as Error).message).toBe('Discord answered 404');
  });

  it('a transport failure becomes a fixed message', async () => {
    const { sender: s } = sender(() =>
      Promise.reject(new Error('connect ECONNREFUSED 93.184.216.34:443')),
    );
    await expect(s.send(WEBHOOK, { username: 'Business OS', content: 'hi' })).rejects.toThrow(
      new DiscordSendError('outbound call failed'),
    );
  });

  it('sends the avatar only when given', async () => {
    const { post, sender: s } = sender(() => Promise.resolve({ status: 204, bodyText: '' }));
    await s.send(WEBHOOK, {
      username: 'Acme OS Bot',
      content: 'hi',
      avatarUrl: 'https://files.example/logo.png',
    });
    expect(post.mock.calls[0]?.[2]).toBe(
      '{"username":"Acme OS Bot","content":"hi","avatar_url":"https://files.example/logo.png","allowed_mentions":{"parse":[]}}',
    );
  });
});
