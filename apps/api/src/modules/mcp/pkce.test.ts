import { describe, expect, it } from 'vitest';

import {
  createPkcePair,
  isValidPkceChallenge,
  isValidPkceVerifier,
  s256Challenge,
  verifyPkceS256,
} from './pkce';

describe('PKCE S256 helpers', () => {
  it('matches the RFC 7636 appendix B test vector', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(s256Challenge(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(verifyPkceS256(verifier, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(true);
  });

  it('creates fresh verifier/challenge pairs with S256', () => {
    const a = createPkcePair();
    const b = createPkcePair();
    expect(a.method).toBe('S256');
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.challenge).toBe(s256Challenge(a.verifier));
    expect(isValidPkceVerifier(a.verifier)).toBe(true);
    expect(isValidPkceChallenge(a.challenge)).toBe(true);
  });

  it('rejects a wrong verifier, malformed values and non-S256 input', () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifyPkceS256(`${verifier}x`, challenge)).toBe(false);
    expect(verifyPkceS256('', challenge)).toBe(false);
    expect(verifyPkceS256(verifier, '')).toBe(false);
    expect(verifyPkceS256(verifier, 'short')).toBe(false);
    expect(verifyPkceS256({}, challenge)).toBe(false);
    expect(isValidPkceVerifier('too-short')).toBe(false);
    expect(isValidPkceVerifier('x'.repeat(129))).toBe(false);
    expect(isValidPkceChallenge('has space'.padEnd(43, 'x'))).toBe(false);
  });
});
