import { describe, expect, it } from 'vitest';

import {
  RecordSignInBodySchema,
  SessionDtoSchema,
  sessionIndexKey,
  sessionRevokeKey,
} from './sessions.js';

describe('session key builders', () => {
  it('builds the session index and revoke keys', () => {
    expect(sessionIndexKey('312345678901234567')).toBe('bos:sessions:312345678901234567');
    expect(sessionRevokeKey('a'.repeat(64))).toBe(`bos:sess-revoked:${'a'.repeat(64)}`);
  });
});

describe('session schemas', () => {
  it('accept the API shapes and refuse a bad ref', () => {
    const session = {
      ref: 'a'.repeat(64),
      app: 'workspace',
      browser: 'Chrome 131',
      system: 'Windows',
      ip: null,
      startedAt: null,
      lastSeenAt: null,
      current: true,
    };
    expect(SessionDtoSchema.safeParse(session).success).toBe(true);
    expect(SessionDtoSchema.safeParse({ ...session, ref: 'a'.repeat(63) }).success).toBe(false);
    expect(
      RecordSignInBodySchema.safeParse({
        app: 'workspace',
        sessionRef: 'a'.repeat(64),
        ip: null,
        userAgent: 'x'.repeat(501),
      }).success,
    ).toBe(false);
  });
});
