// The webhook send (unit X-S04): guard the address, sign the exact body, post it pinned to the checked address.
// The guard and the post are injected (WEBHOOK_OUTBOUND), so tests run with a fake receiver.
import { assertPublicHttpsUrl } from '../net/outbound-url.guard';
import { type PinnedAnswer, type PinnedTarget, postJsonPinned } from '../net/pinned-https';

export type WebhookGuard = (url: string) => Promise<PinnedTarget>;
export type WebhookPost = (
  target: PinnedTarget,
  url: URL,
  body: string,
  timeoutMs: number,
  extraHeaders: Readonly<Record<string, string>>,
) => Promise<PinnedAnswer>;
export interface WebhookOutbound {
  guard: WebhookGuard;
  post: WebhookPost;
}
/** The test seam: tests inject a fake guard and post; production uses the guard and the pinned post of X-G04. */
export const WEBHOOK_OUTBOUND = Symbol('WEBHOOK_OUTBOUND');
export const WEBHOOK_PRODUCTION_OUTBOUND: WebhookOutbound = {
  guard: assertPublicHttpsUrl,
  post: postJsonPinned,
};
export const WEBHOOK_CLOCK = Symbol('WEBHOOK_CLOCK');

export interface SignedPostInput {
  url: string;
  secret: string;
  /** The exact JSON text that is signed and sent. */
  body: string;
  eventType: string;
  /** app.webhook_deliveries.id, or the literal `test`. */
  deliveryId: string;
  nowSeconds: number;
}
export type SignedPostOutcome =
  | { ok: true; responseStatus: number; durationMs: number }
  | { ok: false; responseStatus: number | null; error: string; durationMs: number };

/** Guard, sign, post. Never throws. Opens no transaction; call it only outside withTx. */
export function postSigned(
  outbound: WebhookOutbound,
  input: SignedPostInput,
): Promise<SignedPostOutcome> {
  void outbound;
  void input;
  throw new Error('not implemented');
}
