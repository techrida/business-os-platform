import { describe, expect, it } from 'vitest';

import { checkErrorMessage, invariantMessage, type InvariantCheck } from './invariants.checks';

describe('invariant alert sentences', () => {
  it.each([
    [
      'numbering.gap',
      'Numbering check failed: 3 number series do not match their documents. First: D.',
    ],
    [
      'allocation.cap',
      'Allocation check failed: 3 open items are allocated beyond their amount or below zero. First open item D.',
    ],
    ['audit.chain', 'Audit chain check failed: D.'],
    [
      'files.missing',
      'File check failed: 3 clean files are missing from the file store. First version D.',
    ],
    [
      'files.stray',
      'File check failed: 3 stored files belong to no document version. First file D.',
    ],
  ] as const)('writes the %s alert sentence from counts and ids only', (check, expected) => {
    expect(invariantMessage({ check, count: 3, detail: 'D' })).toBe(expected);
  });

  it('uses an error name without exposing the error message', () => {
    const message = checkErrorMessage(
      'audit.chain' satisfies InvariantCheck,
      new TypeError('secret row text'),
    );

    expect(message).toBe('Nightly check audit.chain could not run: TypeError.');
    expect(message).not.toContain('secret');
  });
});
