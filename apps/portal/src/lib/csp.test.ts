import { describe, expect, it } from 'vitest';

import { buildContentSecurityPolicy, issuerOriginOf, newNonce } from './csp';

const scriptSrc = (policy: string) =>
  policy.split('; ').find((directive) => directive.startsWith('script-src'));

describe('buildContentSecurityPolicy', () => {
  it('writes the page policy with the nonce, strict-dynamic and the issuer', () => {
    expect(
      buildContentSecurityPolicy({
        nonce: 'abc123',
        issuerOrigin: 'https://auth.example.com',
        dev: false,
        frameAncestors: "'none'",
      }),
    ).toBe(
      "default-src 'self'; script-src 'self' 'nonce-abc123' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self' https://auth.example.com; frame-ancestors 'none'",
    );
  });

  it('adds unsafe-eval only in development', () => {
    const options = {
      nonce: 'abc123',
      issuerOrigin: 'https://auth.example.com',
      frameAncestors: "'none'",
    } as const;
    expect(scriptSrc(buildContentSecurityPolicy({ ...options, dev: true }))).toBe(
      "script-src 'self' 'nonce-abc123' 'strict-dynamic' 'unsafe-eval'",
    );
    expect(buildContentSecurityPolicy({ ...options, dev: false })).not.toContain('unsafe-eval');
  });

  it('writes the fixed policy without a nonce or an issuer', () => {
    const policy = buildContentSecurityPolicy({
      nonce: null,
      issuerOrigin: null,
      dev: false,
      frameAncestors: "'self'",
    });
    expect(policy).toContain("script-src 'self';");
    expect(policy).toContain("form-action 'self';");
    expect(policy.endsWith("frame-ancestors 'self'")).toBe(true);
  });

  it.each(
    [null, 'n'].flatMap((nonce) =>
      [null, 'https://auth.example.com'].flatMap((issuerOrigin) =>
        [true, false].map((dev) => ({ nonce, issuerOrigin, dev })),
      ),
    ),
  )('never allows inline script (%o)', ({ nonce, issuerOrigin, dev }) => {
    const policy = buildContentSecurityPolicy({
      nonce,
      issuerOrigin,
      dev,
      frameAncestors: "'none'",
    });
    expect(scriptSrc(policy)).not.toContain("'unsafe-inline'");
    expect(policy).not.toContain('https:;');
    expect(policy).not.toContain('https: ');
    expect(policy.endsWith('https:')).toBe(false);
  });
});

describe('issuerOriginOf', () => {
  it.each([
    ['https://auth.example.com/oauth/v2', 'https://auth.example.com'],
    [undefined, null],
    ['', null],
    ['not a url', null],
    ['http://auth.example.com', null],
  ])('takes the origin of an https issuer and nothing else (%s)', (value, expected) => {
    expect(issuerOriginOf(value)).toBe(expected);
  });
});

describe('newNonce', () => {
  it('makes a fresh 16-byte nonce each call', () => {
    const first = newNonce();
    const second = newNonce();
    expect(first).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(second).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(first).not.toBe(second);
  });
});
