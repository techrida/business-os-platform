// Bounce handling: what happens after Postal tells us an email could not be delivered.
// Serves the Reliability NFR (Non-Functional Requirement: a measurable quality target): a customer
// address that bounces must stop receiving mail we keep trying to send, and the operator must be able to
// see why a quotation email never arrived.
//
// Two rules keep the public webhook safe:
//   - Postal's signature is checked first (verifyPostalSignature), and with no public key configured nothing passes;
//   - the payload is trusted for two things only: the event name and the message id. The row to mark is
//     found by that message id across tenants (the same way the drainer reads the outbox), never by an
//     address, a tenant id or an organization id taken from the payload.
import { type KeyObject, verify } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { z } from 'zod';

/** hard = the address is bad (stop sending to it); soft = a temporary failure (Postal keeps retrying). */
export type BounceKind = 'hard' | 'soft';

export interface BounceMark {
  /** Message-ID header value without angle brackets, as the outbox stored it after the send. */
  messageId: string;
  kind: BounceKind;
}

/** Where a bounce is written. The SQL implementation is in bounce.store.ts; unit tests use a fake. */
export abstract class BounceStore {
  /**
   * Marks the outbox row sent with this message id as bounced and, for a hard bounce, stops the emails
   * still waiting for the same recipient. Returns how many rows matched the message id (0 = not ours).
   */
  abstract markBounced(mark: BounceMark): Promise<number>;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The two signature headers Postal puts on a webhook, as received (either may be absent). */
export interface PostalSignatures {
  /** X-Postal-Signature-256: base64 RSA-SHA256 of the raw body. */
  sha256?: string | undefined;
  /** X-Postal-Signature: base64 RSA-SHA1 of the raw body (Postal's legacy header). */
  sha1?: string | undefined;
}

/**
 * True only when Postal's signature verifies over the raw body with the Postal server's public key. Postal signs
 * the exact body it sends with its own RSA signing key (postalserver/postal lib/postal/http.rb, lib/postal/signer.rb)
 * and sends both headers. When the SHA-256 header is present only it counts, so a forged or stripped SHA-256
 * signature cannot fall back to SHA-1; the SHA-1 header is used only when Postal (an older version) sent no other.
 * Never throws: every malformed input is just `false`.
 *
 * Replay (R7 U1-05): the signature covers the body only, so a captured request verifies again. No event-id guard
 * is added: a guard needs a store (a table or a Valkey key set), and a replay is harmless today because
 * markBounced only rewrites the same outbox row to the same state and a hard bounce re-stops only mail that is
 * still pending.
 */
export function verifyPostalSignature(
  rawBody: Buffer,
  signatures: PostalSignatures,
  publicKey: KeyObject,
): boolean {
  const [algorithm, given] =
    signatures.sha256 !== undefined ? ['sha256', signatures.sha256] : ['sha1', signatures.sha1];
  const signature = given?.trim() ?? '';
  // Shape first: Buffer.from(base64) silently skips bad characters.
  if (!BASE64.test(signature)) return false;
  try {
    return verify(algorithm, rawBody, publicKey, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

/** Only the fields we act on. Everything else in Postal's payload (addresses, subjects, output) is ignored. */
const PostalEvent = z.object({
  event: z.string().min(1).max(100),
  payload: z
    .object({
      status: z.string().max(50).optional(),
      message: z
        .object({ message_id: z.string().max(500).optional() })
        .partial()
        .optional(),
      original_message: z
        .object({ message_id: z.string().max(500).optional() })
        .partial()
        .optional(),
    })
    .partial()
    .optional(),
});

/** What the controller reports back: only for logs and tests, never in the HTTP answer. */
export type BounceOutcome = 'ignored' | 'no_message_id' | 'unknown_message' | 'recorded';

/** `<id@host>` and `id@host` are the same Message-ID; the outbox keeps whatever the SMTP library returned. */
function normalizeMessageId(raw: string | undefined): string | undefined {
  const id = raw?.trim().replace(/^<|>$/g, '').trim();
  return id === undefined || id === '' ? undefined : id;
}

@Injectable()
export class BounceService {
  constructor(private readonly store: BounceStore) {}

  /** Throws ZodError for a body that is not an event object; the controller turns that into 400. */
  async handle(body: unknown): Promise<BounceOutcome> {
    const event = PostalEvent.parse(body);
    const payload = event.payload ?? {};

    let kind: BounceKind;
    let rawId: string | undefined;
    if (event.event === 'MessageBounced') {
      // A bounce message came back for an email we sent: the address is bad or the mailbox is gone.
      kind = 'hard';
      rawId = payload.original_message?.message_id ?? payload.message?.message_id;
    } else if (event.event === 'MessageDeliveryFailed') {
      kind = payload.status === 'HardFail' ? 'hard' : 'soft';
      rawId = payload.message?.message_id ?? payload.original_message?.message_id;
    } else {
      return 'ignored';
    }

    const messageId = normalizeMessageId(rawId);
    if (messageId === undefined) return 'no_message_id';
    const matched = await this.store.markBounced({ messageId, kind });
    return matched > 0 ? 'recorded' : 'unknown_message';
  }
}
