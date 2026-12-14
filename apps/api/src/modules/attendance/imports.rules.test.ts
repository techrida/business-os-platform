import { describe, expect, it } from 'vitest';

import { punchDays, punchPayloadHash, rowsDigest } from './imports.rules';

const PUNCH = {
  deviceUserId: '101',
  punchedAt: new Date('2026-12-04T03:16:13.000Z'),
  punchType: '0',
  verifyMode: '1',
};

describe('the import rules', () => {
  it('R1 the payload hash depends on every field and the device', () => {
    const hash = punchPayloadHash('SN-1', PUNCH);

    expect(punchPayloadHash('SN-1', PUNCH)).toBe(hash);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const variants = [
      punchPayloadHash('SN-2', PUNCH),
      punchPayloadHash('SN-1', { ...PUNCH, punchType: 'x' }),
      punchPayloadHash('SN-1', {
        ...PUNCH,
        punchedAt: new Date(PUNCH.punchedAt.getTime() + 1_000),
      }),
    ];
    expect(new Set([hash, ...variants]).size).toBe(4);

    // A delimiter inside a field must not collide with the next field: the same serial, device user and time with
    // punchType 'in|face' and no verify mode is not the same punch as type 'in' and verify mode 'face|'.
    const pipeInType = punchPayloadHash('SN-1', {
      ...PUNCH,
      punchType: 'in|face',
      verifyMode: null,
    });
    const pipeInVerify = punchPayloadHash('SN-1', {
      ...PUNCH,
      punchType: 'in',
      verifyMode: 'face|',
    });
    expect(pipeInType).not.toBe(pipeInVerify);
  });

  it('R2 the digest ignores order and is null for nothing', () => {
    expect(rowsDigest(['a', 'b'])).toBe(rowsDigest(['b', 'a']));
    expect(rowsDigest([])).toBeNull();
    expect(punchDays([new Date('2026-12-04T18:30:00Z'), new Date('2026-12-04T03:00:00Z')])).toEqual(
      ['2026-12-04', '2026-12-05'],
    );
  });
});
