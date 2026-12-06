// The webhook signature (unit X-S04): `X-BOS-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`.
// The HMAC key is the 64-character secret TEXT as UTF-8, not its hex-decoded bytes (the receiver docs say so).
import { createHmac, timingSafeEqual } from 'node:crypto';

import { WEBHOOK_SIGNATURE_TOLERANCE_SECONDS } from './webhooks.constants';

/** `t=<timestampSeconds>,v1=<lower-case hex of HMAC-SHA256(secret, "<t>.<rawBody>")>`. */
export function signWebhookBody(secret: string, timestampSeconds: number, rawBody: string): string {
  if (!Number.isInteger(timestampSeconds) || timestampSeconds < 0) {
    throw new Error('timestampSeconds must be a whole number of seconds');
  }
  const hex = createHmac('sha256', secret)
    .update(`${timestampSeconds}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${timestampSeconds},v1=${hex}`;
}

/** What a receiver does. Never throws: any malformed header is false. */
export function verifyWebhookSignature(
  secret: string,
  header: string,
  rawBody: string,
  nowSeconds: number,
  toleranceSeconds: number = WEBHOOK_SIGNATURE_TOLERANCE_SECONDS,
): boolean {
  try {
    let t: string | undefined;
    const signatures: string[] = [];
    for (const part of header.split(',')) {
      const index = part.indexOf('=');
      if (index <= 0) continue;
      const key = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      if (key === 't' && t === undefined) t = value;
      else if (key === 'v1') signatures.push(value);
    }
    if (t === undefined || !/^\d+$/.test(t)) return false;
    if (signatures.length === 0) return false;
    if (Math.abs(nowSeconds - Number(t)) > toleranceSeconds) return false;
    const expected = Buffer.from(
      createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest('hex'),
      'utf8',
    );
    for (const s of signatures) {
      const candidate = Buffer.from(s, 'utf8');
      if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) return true;
    }
    return false;
  } catch {
    return false;
  }
}
