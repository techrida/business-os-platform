/** Lower case, because Next.js reads the request header under this name. */
export const CSP_HEADER = 'content-security-policy';

export interface CspOptions {
  /** The per-request nonce, or null for the fixed policy of responses the proxy never sees. */
  nonce: string | null;
  /** Origin of the sign-in service, for example `https://auth.example.com`, or null when unknown. */
  issuerOrigin: string | null;
  /** Optional portal origin allowed for dev persona switcher form POSTs when dev tools are active. */
  portalFormOrigin?: string | null;
  /** True only under `next dev`: React's dev tooling needs `'unsafe-eval'`. */
  dev: boolean;
  /** `'self'` only for the document preview routes, which the app frames itself. */
  frameAncestors: "'none'" | "'self'";
}

export function buildContentSecurityPolicy(options: CspOptions): string {
  let scriptSrc = "script-src 'self'";
  if (options.nonce !== null) scriptSrc += ` 'nonce-${options.nonce}' 'strict-dynamic'`;
  if (options.dev) scriptSrc += " 'unsafe-eval'";
  let formAction = "form-action 'self'";
  if (options.issuerOrigin !== null) formAction += ` ${options.issuerOrigin}`;
  if (options.portalFormOrigin) formAction += ` ${options.portalFormOrigin}`;
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    // The PDF viewer's pdf.js worker is a bundled same-origin asset. No blob: and no CDN.
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    formAction,
    `frame-ancestors ${options.frameAncestors}`,
  ].join('; ');
}

export function issuerOriginOf(value: string | undefined): string | null {
  if (value === undefined || value === '') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  return url.origin;
}

export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64');
}
