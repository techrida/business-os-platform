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
  async send(webhookUrl: string, message: DiscordMessage): Promise<void> {
    const target = await this.outbound.guard(webhookUrl);
    const url = new URL(webhookUrl);
    // An empty `parse` list stops the text from pinging anyone (@everyone, roles, users).
    const body = JSON.stringify({
      username: message.username,
      content: message.content,
      ...(message.avatarUrl === undefined ? {} : { avatar_url: message.avatarUrl }),
      allowed_mentions: { parse: [] },
    });
    let answer: PinnedAnswer;
    try {
      answer = await this.outbound.post(target, url, body);
    } catch (error) {
      // A Node error message can carry the address: keep only the two fixed transport texts.
      throw new DiscordSendError(
        error instanceof Error && TRANSPORT_MESSAGES.has(error.message)
          ? error.message
          : 'outbound call failed',
      );
    }
    // The answer body is never put in the error: Discord may echo the request.
    if (answer.status < 200 || answer.status > 299)
      throw new DiscordSendError(`Discord answered ${answer.status}`);
  }
}
