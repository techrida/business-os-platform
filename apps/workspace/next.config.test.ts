import { describe, expect, it } from 'vitest';

import nextConfig from './next.config';
import { buildContentSecurityPolicy } from './src/lib/csp';

/** The Content-Security-Policy value of the header rule for `source`. */
const policyOf = async (source: string) => {
  const rules = await nextConfig.headers!();
  return rules
    .find((rule) => rule.source === source)!
    .headers.find((header) => header.key === 'Content-Security-Policy')!.value;
};

const scriptSrc = (policy: string) =>
  policy.split('; ').find((directive) => directive.startsWith('script-src'));

describe('workspace next.config', () => {
  it('redirects legacy warehouse list and detail URLs into Inventory', async () => {
    expect(await nextConfig.redirects!()).toContainEqual({
      source: '/settings/inventory/warehouses/:path*',
      destination: '/inventory/warehouses/:path*',
      permanent: false,
    });
  });

  it('serves images as they are, without the server-side image library', () => {
    expect(nextConfig.images?.unoptimized).toBe(true);
  });

  it('the check-in page allows camera and location, and only there', async () => {
    const rules = await nextConfig.headers!();
    const policies = rules.flatMap((rule) =>
      rule.headers
        .filter((header) => header.key === 'Permissions-Policy')
        .map((header) => ({ source: rule.source, value: header.value })),
    );
    expect(policies).toEqual([
      {
        source: '/attendance/check-in',
        value: 'camera=(self), microphone=(), geolocation=(self)',
      },
    ]);
  });

  it("the fixed policy is the builder's policy without a nonce or an issuer", async () => {
    const fixed = { nonce: null, issuerOrigin: null, dev: false } as const;
    expect(await policyOf('/:path*')).toBe(
      buildContentSecurityPolicy({ ...fixed, frameAncestors: "'none'" }),
    );
    for (const preview of [
      '/api/documents/:documentId/versions/:versionId/preview',
      '/invoices/:id/document/preview',
    ]) {
      expect(await policyOf(preview)).toBe(
        buildContentSecurityPolicy({ ...fixed, frameAncestors: "'self'" }),
      );
    }
  });

  it('no header value allows inline script or any https site', async () => {
    const rules = await nextConfig.headers!();
    const policies = rules
      .flatMap((rule) => rule.headers)
      .filter((header) => header.key === 'Content-Security-Policy')
      .map((header) => header.value);
    expect(policies.length).toBeGreaterThan(0);
    for (const policy of policies) {
      expect(scriptSrc(policy)).not.toContain("'unsafe-inline'");
      expect(policy.split(/[;\s]+/)).not.toContain('https:');
    }
  });
});
