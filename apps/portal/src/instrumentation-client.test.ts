import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const zodGlobal = globalThis as { __zod_globalConfig?: { jitless?: boolean } };
const readZodConfig = (): { jitless?: boolean } | undefined => zodGlobal.__zod_globalConfig;

describe('instrumentation-client', () => {
  let previous: { jitless?: boolean } | undefined;

  beforeEach(() => {
    previous = readZodConfig();
    vi.resetModules();
  });

  afterEach(() => {
    if (previous === undefined) {
      delete zodGlobal.__zod_globalConfig;
    } else {
      zodGlobal.__zod_globalConfig = previous;
    }
    vi.unstubAllEnvs();
  });

  it('enables Zod jitless mode without importing zod so strict CSP never sees script-src eval', async () => {
    const source = readFileSync(join(__dirname, 'instrumentation-client.ts'), 'utf8');
    expect(source).not.toMatch(/from\s+['"]zod(?:\/|['"])/);

    delete zodGlobal.__zod_globalConfig;
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BOS_DEV_TOOLS', '0');

    await import('./instrumentation-client');
    expect(readZodConfig()?.jitless).toBe(true);

    const { z } = await import('zod');
    const { util } = await import('zod/v4/core');
    expect(z.config().jitless).toBe(true);
    expect(util.allowsEval.value).toBe(false);
    expect(z.object({ ok: z.boolean() }).parse({ ok: true })).toEqual({ ok: true });
  });
});
