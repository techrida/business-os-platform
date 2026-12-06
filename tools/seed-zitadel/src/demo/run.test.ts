import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { assertDemoSeedAllowed } from './run.js';

const source = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8');

describe('demo seed guards', () => {
  it('the demo seed refuses to run without BOS_DEMO_SEED=1', () => {
    expect(() => assertDemoSeedAllowed({})).toThrow(/BOS_DEMO_SEED=1/);
    expect(() => assertDemoSeedAllowed({ BOS_DEMO_SEED: '0' })).toThrow(/BOS_DEMO_SEED=1/);
    expect(() => assertDemoSeedAllowed({ BOS_DEMO_SEED: 'true' })).toThrow(/BOS_DEMO_SEED=1/);
    expect(() => assertDemoSeedAllowed({ BOS_DEMO_SEED: '1' })).not.toThrow();
  });

  it('production bootstrap and the dev seed entry never import demo/ statically', () => {
    const bootstrap = source('../bootstrap-prod.ts');
    const index = source('../index.ts');
    expect(bootstrap).not.toMatch(/from '\.\/demo\//);
    expect(index).not.toMatch(/from '\.\/demo\//);
    expect(index).toContain("import('./demo/run.js')");
  });
});
