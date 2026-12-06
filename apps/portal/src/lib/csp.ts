/** Lower case, because Next.js reads the request header under this name. */
export const CSP_HEADER = 'content-security-policy';

export interface CspOptions {
  /** The per-request nonce, or null for the fixed policy of responses the proxy never sees. */
  nonce: string | null;
  /** Origin of the sign-in service, for example `https://auth.example.com`, or null when unknown. */
  issuerOrigin: string | null;
  /** True only under `next dev`: React's dev tooling needs `'unsafe-eval'`. */
  dev: boolean;
  /** `'self'` only for the document preview routes, which the app frames itself. */
  frameAncestors: "'none'" | "'self'";
}

export function buildContentSecurityPolicy(options: CspOptions): string {
  void options;
  throw new Error('not implemented');
}

export function issuerOriginOf(value: string | undefined): string | null {
  void value;
  throw new Error('not implemented');
}

export function newNonce(): string {
  throw new Error('not implemented');
}
