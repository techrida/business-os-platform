import { afterEach, describe, expect, it, vi } from 'vitest';

import nextConfig from './next.config';
import { buildContentSecurityPolicy } from './src/lib/csp';

describe('portal next.config', () => {
  it('serves images as they are, without the server-side image library', () => {
    expect(nextConfig.images?.unoptimized).toBe(true);
  });

  it("the fixed policy is the builder's policy without a nonce or an issuer", async () => {
    const rules = await nextConfig.headers!();
    const policy = rules
      .find((rule) => rule.source === '/:path*')!
      .headers.find((header) => header.key === 'Content-Security-Policy')!.value;
    expect(policy).toBe(
      buildContentSecurityPolicy({
        nonce: null,
        issuerOrigin: null,
        dev: false,
        frameAncestors: "'none'",
      }),
    );
    expect(policy.split('; ').find((d) => d.startsWith('script-src'))).not.toContain(
      "'unsafe-inline'",
    );
    expect(policy.split(/[;\s]+/)).not.toContain('https:');
  });
});

describe('portal cookie isolation', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ['dev', '__Host-bos_p4testrun_portal'],
    ['production', '__Host-bos_portal'],
  ])('uses the correct cookie prefix for a %s build', async (profile, prefix) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BOS_BUILD_PROFILE', profile);
    vi.stubEnv('BOS_DEV_COOKIE_NAMESPACE', 'p4testrun');
    vi.resetModules();
    const config = (await import('./next.config')).default;
    expect(config.env?.BOS_PORTAL_COOKIE_PREFIX).toBe(prefix);
  });
});

describe('portal build folder', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('builds into the folder BOS_NEXT_DIST_DIR names, and refuses any other shape', async () => {
    vi.stubEnv('BOS_NEXT_DIST_DIR', '.next-gate');
    vi.resetModules();
    expect((await import('./next.config')).default.distDir).toBe('.next-gate');

    vi.unstubAllEnvs();
    vi.resetModules();
    expect((await import('./next.config')).default.distDir).toBe('.next');

    vi.stubEnv('BOS_BUILD_PROFILE', 'dev');
    vi.resetModules();
    expect((await import('./next.config')).default.distDir).toBe('.next-devtools');

    vi.unstubAllEnvs();
    vi.stubEnv('BOS_NEXT_DIST_DIR', '../elsewhere');
    vi.resetModules();
    await expect(import('./next.config')).rejects.toThrow(/BOS_NEXT_DIST_DIR must look like/);
  });
});
