import { describe, expect, it } from 'vitest';

import manifest from './manifest';

describe('manifest', () => {
  it('PM1 the portal manifest names the portal', () => {
    const result = manifest();
    expect(result.name).toBe('Customer portal - Business OS');
    expect(result.short_name).toBe('Business OS');
    expect(result.icons).toHaveLength(3);
  });
});
