import { describe, expect, it } from 'vitest';

import { PeopleGoLiveDtoSchema } from './go-live.js';

describe('People go-live contract (H27)', () => {
  it('parses the DTO and refuses unknown states and extra properties', () => {
    const value = {
      ready: false,
      items: [
        {
          key: 'leave.year_open',
          label: 'Leave year',
          state: 'empty',
          blocksGoLive: true,
          href: '/settings/people/leave-types',
        },
      ],
    };

    expect(PeopleGoLiveDtoSchema.parse(value)).toEqual(value);
    expect(
      PeopleGoLiveDtoSchema.safeParse({
        ...value,
        items: [{ ...value.items[0], state: 'missing' }],
      }).success,
    ).toBe(false);
    expect(
      PeopleGoLiveDtoSchema.safeParse({
        ...value,
        items: [{ ...value.items[0], note: 'extra' }],
      }).success,
    ).toBe(false);
  });
});
