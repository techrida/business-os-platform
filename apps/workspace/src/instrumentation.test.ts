import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetEnvForTests } from './lib/env';

vi.mock('./lib/valkey-instance.server', () => ({ startValkeyInstanceWatch: vi.fn() }));

describe('register (server start)', () => {
  let exit: ReturnType<typeof vi.spyOn>;
  let errors: string[];
  beforeEach(() => {
    __resetEnvForTests();
    errors = [];
    vi.spyOn(console, 'error').mockImplementation(
      (line: unknown) => void errors.push(String(line)),
    );
    exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('NEXT_PHASE', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    __resetEnvForTests();
  });

  it('stops the server when the OIDC client secret is missing, naming the variable only', async () => {
    vi.stubEnv('OIDC_CLIENT_SECRET', '');
    vi.stubEnv('VALKEY_URL', 'redis://:s3cret-pass@valkey:6379');
    const { register } = await import('./instrumentation');
    await register();
    expect(exit).toHaveBeenCalledWith(1);
    expect(errors.join('\n')).toMatch(/OIDC_CLIENT_SECRET/);
    expect(errors.join('\n')).not.toContain('s3cret-pass');
  });

  it('does not read the env during next build', async () => {
    vi.stubEnv('NEXT_PHASE', 'phase-production-build');
    const { register } = await import('./instrumentation');
    await register();
    expect(exit).not.toHaveBeenCalled();
  });
});
