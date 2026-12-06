import { describe, expect, it } from 'vitest';

import { SearchQuerySchema } from './search.js';

describe('SearchQuerySchema', () => {
  it('query trims, needs 2 characters and caps limit', () => {
    expect(SearchQuerySchema.safeParse({ q: ' a ' }).success).toBe(false);
    expect(SearchQuerySchema.safeParse({ q: 'ab' }).success).toBe(true);
    expect(SearchQuerySchema.parse({ q: 'ab' }).limit).toBe(5);
    expect(SearchQuerySchema.safeParse({ q: 'ab', limit: '11' }).success).toBe(false);
  });
});
