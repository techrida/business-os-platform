import { describe, expect, it } from 'vitest';

import { invitePrefill } from './invite-prefill';

describe('invitePrefill', () => {
  it('reads the name and email Invite again put in the address', () => {
    expect(
      invitePrefill({ givenName: ' Asha ', familyName: 'Rai', email: 'asha@example.test' }),
    ).toEqual({ givenName: 'Asha', familyName: 'Rai', email: 'asha@example.test' });
  });

  it('keeps only what fits a field, and nothing for a repeated or overlong value', () => {
    expect(invitePrefill({ givenName: ['a', 'b'], email: 'x'.repeat(400) })).toEqual({});
    expect(invitePrefill({})).toEqual({});
  });
});
