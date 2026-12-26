// PKCE (RFC 7636) helpers for the MCP OAuth bridge. Pure: no I/O, so unit tests can call
// every function directly and the authorize/token paths share one implementation.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** OAuth PKCE verifiers are 43 to 128 unreserved characters (RFC 7636 §4.1). */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
/** An S256 challenge is the base64url of 32 bytes: 43 characters without padding. */
const CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/;

/** A random opaque token as base64url (no padding by default). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** The S256 transform: base64url(SHA-256(ASCII(verifier))). */
export function s256Challenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
  readonly method: 'S256';
}

/** Fresh verifier/challenge pair for one authorization request. */
export function createPkcePair(): PkcePair {
  const verifier = randomToken(32);
  return { verifier, challenge: s256Challenge(verifier), method: 'S256' };
}

export function isValidPkceVerifier(value: unknown): value is string {
  return typeof value === 'string' && VERIFIER.test(value);
}

export function isValidPkceChallenge(value: unknown): value is string {
  return typeof value === 'string' && CHALLENGE.test(value);
}

/** Constant-time comparison of a verifier's S256 challenge with the expected challenge. */
export function verifyPkceS256(verifier: unknown, challenge: unknown): boolean {
  if (!isValidPkceVerifier(verifier) || !isValidPkceChallenge(challenge)) return false;
  const actual = Buffer.from(s256Challenge(verifier), 'ascii');
  const expected = Buffer.from(challenge, 'ascii');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
