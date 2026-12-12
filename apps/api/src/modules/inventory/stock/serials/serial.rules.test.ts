import { describe, expect, it } from 'vitest';

import { firstRepeat, STATUS_WORDS } from './serial.rules';

describe('serial rules', () => {
  it('finds repeated numbers ignoring case and space', () => {
    expect(firstRepeat(['A1', ' a1 '])).toBe('a1');
    expect(firstRepeat(['A1', 'A2'])).toBeNull();
    expect(Object.keys(STATUS_WORDS)).toHaveLength(8);
  });
});
