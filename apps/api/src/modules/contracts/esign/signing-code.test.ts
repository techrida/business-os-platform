import { createHash, randomBytes } from 'node:crypto';

import {
  CONTRACT_SIGNATURE_EVENT_KINDS as DB_EVENT_KINDS,
  CONTRACT_SIGNATURE_METHODS as DB_METHODS,
  CONTRACT_SIGNATURE_REQUEST_STATUSES as DB_REQUEST_STATUSES,
  CONTRACT_SIGNER_PARTIES as DB_PARTIES,
  CONTRACT_SIGNER_STATUSES as DB_SIGNER_STATUSES,
} from '@bos/db';
import {
  CONTRACT_SIGNATURE_EVENT_KINDS,
  CONTRACT_SIGNATURE_METHODS,
  CONTRACT_SIGNATURE_REQUEST_STATUSES,
  CONTRACT_SIGNER_PARTIES,
  CONTRACT_SIGNER_STATUSES,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { FieldCipher } from '../../../platform/crypto/field-cipher';
import { FieldKeyring } from '../../../platform/config/config';
import { generateSigningCode, hashSigningCode, maskEmail, verifySigningCode } from './signing-code';

describe('signing code (C16)', () => {
  it('C1 codes are six digits', () => {
    for (let i = 0; i < 200; i += 1) expect(generateSigningCode()).toMatch(/^[0-9]{6}$/);
  });

  it('C2 the hash is keyed and bound to the signer', () => {
    const key = randomBytes(32);
    const cipher = new FieldCipher(new FieldKeyring('k1', 'k1', new Map([['k1', key]])));
    const otherCipher = new FieldCipher(
      new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]])),
    );
    const stored = hashSigningCode(cipher, 'S1', '480913');

    expect(stored.toString('utf8')).not.toBe(createHash('sha256').update('480913').digest('hex'));
    expect(stored).not.toEqual(hashSigningCode(cipher, 'S2', '480913'));
    expect(verifySigningCode(cipher, 'S1', '480913', stored)).toBe(true);
    expect(verifySigningCode(cipher, 'S1', '480914', stored)).toBe(false);
    expect(verifySigningCode(otherCipher, 'S1', '480913', stored)).toBe(false);
  });

  it('C3 emails are masked', () => {
    expect(maskEmail('parbati@bookish.test')).toBe('pa…@bookish.test');
    expect(maskEmail('a@x.test')).toBe('a…@x.test');
    expect(maskEmail('nope')).toBe('…');
  });

  it('C5 the enum lists agree', () => {
    expect(DB_REQUEST_STATUSES).toEqual(CONTRACT_SIGNATURE_REQUEST_STATUSES);
    expect(DB_PARTIES).toEqual(CONTRACT_SIGNER_PARTIES);
    expect(DB_SIGNER_STATUSES).toEqual(CONTRACT_SIGNER_STATUSES);
    expect(DB_METHODS).toEqual(CONTRACT_SIGNATURE_METHODS);
    expect(DB_EVENT_KINDS).toEqual(CONTRACT_SIGNATURE_EVENT_KINDS);
  });
});
