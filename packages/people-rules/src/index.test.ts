import { describe, expect, it } from 'vitest';

describe('@bos/people-rules', () => {
  it('loads as a module', async () => {
    await expect(import('./index.js')).resolves.toBeDefined();
  });
});
