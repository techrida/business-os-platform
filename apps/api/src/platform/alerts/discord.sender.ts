// Posts one message to a Discord webhook. The webhook URL holds the channel's secret token, so nothing here logs,
// throws or returns it: errors carry fixed texts only, and the caller logs.
import { Inject, Injectable } from '@nestjs/common';

import type { PinnedAnswer, PinnedTarget } from '../net/pinned-https';

export interface DiscordMessage {
  username: string;
  content: string;
  /** Public https address of the bot picture. X-G05 passes it (R-65); this unit never sets it. */
  avatarUrl?: string;
}

/** Message is one of a fixed set and never holds the webhook address. */
export class DiscordSendError extends Error {}

export type OutboundGuard = (url: string) => Promise<PinnedTarget>;
export type OutboundPost = (
  target: PinnedTarget,
  url: URL,
  body: string,
  timeoutMs?: number,
) => Promise<PinnedAnswer>;

export const DISCORD_OUTBOUND = Symbol('DISCORD_OUTBOUND');
export interface DiscordOutbound {
  guard: OutboundGuard;
  post: OutboundPost;
}

const TRANSPORT_MESSAGES = new Set(['outbound call timed out', 'outbound call failed']);

@Injectable()
export class DiscordSender {
  constructor(@Inject(DISCORD_OUTBOUND) private readonly outbound: DiscordOutbound) {}

  /** Posts one message. Throws OutboundUrlRefusedError or DiscordSendError. */
  send(_webhookUrl: string, _message: DiscordMessage): Promise<void> {
    throw new Error('not implemented');
  }
}
