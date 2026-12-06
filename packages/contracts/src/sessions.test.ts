import { describe, expect, it } from 'vitest';

import { sessionIndexKey, sessionRevokeKey } from './sessions.js';

describe('session key builders', () => {
  it('builds the session index and revoke keys', () => {
    expect(sessionIndexKey('312345678901234567')).toBe('bos:sessions:312345678901234567');
    expect(sessionRevokeKey('a'.repeat(64))).toBe(`bos:sess-revoked:${'a'.repeat(64)}`);
  });
});
