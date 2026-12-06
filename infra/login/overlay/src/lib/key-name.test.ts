import { describe, expect, it } from 'vitest';
import { defaultKeyName, type KeyNameAgent } from './key-name';

describe('defaultKeyName', () => {
  it.each<[KeyNameAgent, string]>([
    [{ device: {}, os: { name: 'Linux' }, browser: { name: 'Chrome' } }, 'Linux, Chrome'],
    [
      {
        device: { vendor: 'Apple', model: 'iPhone' },
        os: { name: 'iOS' },
        browser: { name: 'Safari' },
      },
      'Apple iPhone, iOS, Safari',
    ],
    [{ device: { model: 'Pixel 9' }, os: { name: 'Android' }, browser: {} }, 'Pixel 9, Android'],
    [{ device: {}, os: {}, browser: {} }, 'Unknown device'],
    [
      { device: { vendor: ' ' }, os: { name: ' Windows ' }, browser: { name: 'Edge' } },
      'Windows, Edge',
    ],
  ])('names a key after device, system and browser with no leading space (%#)', (input, name) => {
    const result = defaultKeyName(input);

    expect(result).toBe(name);
    expect(result).toBe(result.trim());
  });
});
