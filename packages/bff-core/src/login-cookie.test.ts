import { describe, expect, it } from 'vitest';

import {
  addPendingLogin,
  loginCookieAad,
  MAX_LOGIN_PAYLOAD_BYTES,
  MAX_PENDING_LOGINS,
  openLoginCookie,
  type PendingLogin,
  sealLoginCookie,
} from './login-cookie';
import type { Keyring } from './session-crypto';

const RING: Keyring = { currentId: 'k1', keys: new Map([['k1', Buffer.alloc(32, 1)]]) };
const OTHER_RING: Keyring = { currentId: 'k1', keys: new Map([['k1', Buffer.alloc(32, 2)]]) };
const NOW = 1_800_000_000;

function entry(n: number, overrides: Partial<PendingLogin> = {}): PendingLogin {
  return {
    state: `state-${String(n).padStart(12, '0')}`,
    b: String(n % 10).repeat(43),
    codeVerifier: 'v'.repeat(43),
    nonce: `nonce-${n}`,
    returnTo: `/page/${n}`,
    exp: NOW + 600,
    ...overrides,
  };
}

/** Change one character in the middle of a sealed value. */
function tamper(value: string): string {
  const i = Math.floor(value.length / 2);
  return value.slice(0, i) + (value[i] === 'A' ? 'B' : 'A') + value.slice(i + 1);
}

describe('login cookie', () => {
  it('opens what it sealed, only with the same app, key and time', () => {
    const one = entry(1);
    const value = sealLoginCookie([one], loginCookieAad('workspace'), RING);

    expect(openLoginCookie(value, 'ws:login', RING, NOW)).toEqual([one]);
    expect(openLoginCookie(value, 'pt:login', RING, NOW)).toEqual([]);
    expect(openLoginCookie(value, 'ws:login', OTHER_RING, NOW)).toEqual([]);
    expect(openLoginCookie(tamper(value), 'ws:login', RING, NOW)).toEqual([]);
    expect(openLoginCookie(value, 'ws:login', RING, one.exp)).toEqual([]);
    expect(openLoginCookie(undefined, 'ws:login', RING, NOW)).toEqual([]);
    expect(openLoginCookie('', 'ws:login', RING, NOW)).toEqual([]);
  });

  it('keeps at most three sign-ins, newest last, and replaces one with the same state', () => {
    let list: PendingLogin[] = [];
    for (const n of [1, 2, 3, 4]) list = addPendingLogin(list, entry(n));
    expect(MAX_PENDING_LOGINS).toBe(3);
    expect(list).toEqual([entry(2), entry(3), entry(4)]);

    const replaced = entry(3, { nonce: 'again' });
    expect(addPendingLogin(list, replaced)).toEqual([entry(2), entry(4), replaced]);
  });

  it('stays under the cookie limit', () => {
    let list: PendingLogin[] = [];
    for (const n of [1, 2, 3])
      list = addPendingLogin(list, entry(n, { returnTo: '/' + 'r'.repeat(2047) }));
    expect(JSON.stringify({ v: 1, entries: list }).length).toBeLessThanOrEqual(
      MAX_LOGIN_PAYLOAD_BYTES,
    );
    expect(list.at(-1)?.state).toBe(entry(3).state);

    // Multibyte paths count in UTF-8 bytes: 1000 three-byte characters are 3000 bytes, past the limit.
    const wide = addPendingLogin([], entry(8, { returnTo: '/' + '界'.repeat(1000) }));
    expect(wide).toEqual([{ ...entry(8), returnTo: '/' }]);
    const multi: PendingLogin[] = [1, 2, 3].reduce<PendingLogin[]>(
      (list, n) => addPendingLogin(list, entry(n, { returnTo: '/' + '界'.repeat(400) })),
      [],
    );
    expect(Buffer.byteLength(JSON.stringify({ v: 1, entries: multi }))).toBeLessThanOrEqual(
      MAX_LOGIN_PAYLOAD_BYTES,
    );
    expect(sealLoginCookie(multi, 'ws:login', RING).length).toBeLessThanOrEqual(3900);

    const huge = entry(9, { returnTo: '/' + 'x'.repeat(2999) });
    expect(addPendingLogin([], huge)).toEqual([{ ...huge, returnTo: '/' }]);

    // Three entries padded so the payload is exactly MAX_LOGIN_PAYLOAD_BYTES long: the largest list addPendingLogin keeps.
    const base = [entry(1), entry(2), entry(3)];
    const spare = MAX_LOGIN_PAYLOAD_BYTES - JSON.stringify({ v: 1, entries: base }).length;
    let largest: PendingLogin[] = [];
    for (const [i, e] of base.entries()) {
      const pad = Math.floor(spare / 3) + (i === 2 ? spare % 3 : 0);
      largest = addPendingLogin(largest, { ...e, returnTo: e.returnTo + 'y'.repeat(pad) });
    }
    expect(largest).toHaveLength(3);
    expect(JSON.stringify({ v: 1, entries: largest }).length).toBe(MAX_LOGIN_PAYLOAD_BYTES);
    expect(sealLoginCookie(largest, 'ws:login', RING).length).toBeLessThanOrEqual(3900);
  });
});
