// The webhook signature (unit X-S04): `X-BOS-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`.
// The HMAC key is the 64-character secret TEXT as UTF-8, not its hex-decoded bytes (the receiver docs say so).

/** `t=<timestampSeconds>,v1=<lower-case hex of HMAC-SHA256(secret, "<t>.<rawBody>")>`. */
export function signWebhookBody(secret: string, timestampSeconds: number, rawBody: string): string {
  void secret;
  void timestampSeconds;
  void rawBody;
  throw new Error('not implemented');
}

/** What a receiver does. Never throws: any malformed header is false. */
export function verifyWebhookSignature(
  secret: string,
  header: string,
  rawBody: string,
  nowSeconds: number,
  toleranceSeconds?: number,
): boolean {
  void secret;
  void header;
  void rawBody;
  void nowSeconds;
  void toleranceSeconds;
  throw new Error('not implemented');
}
