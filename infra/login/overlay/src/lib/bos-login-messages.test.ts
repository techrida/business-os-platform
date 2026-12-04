import { describe, expect, test } from 'vitest';
import { bosFallbackMessages } from './bos-login-messages';

describe('cancelled invitation text', () => {
  // A cancelled invite deletes the invited user, so its link names a user ZITADEL no longer knows (verify page).
  test('says the invitation was cancelled and who to ask, nothing about the account', () => {
    expect(bosFallbackMessages.verify.errors.inviteGone).toBe(
      'This invitation was cancelled. Ask your admin for a new one.',
    );
  });
});
