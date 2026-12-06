// R-66: the sole Founder of an entity is found from the small-team rule's candidates and taken off the SoD list.
// Pure: the candidate source is a fake, so no database.
// Run: pnpm --filter @bos/api exec vitest run src/platform/sod/sole-founder.test.ts
import { describe, expect, it } from 'vitest';

import type { EligibilityCandidate } from '../authz/sole-eligible';
import type { DbTransaction } from '../db/db.module';
import { soleFounderOf, withoutSoleFounder } from './sole-founder';

const scope = { tenantId: 't', organizationId: 'o' };
const tx = {} as DbTransaction;

const founder: EligibilityCandidate = {
  userId: 'F',
  status: 'active',
  lockReason: null,
  roles: ['founder'],
  membership: { roleKeys: null },
};
const sales = (over: Partial<EligibilityCandidate> = {}): EligibilityCandidate => ({
  userId: 'S',
  status: 'active',
  lockReason: null,
  roles: ['sales'],
  membership: { roleKeys: null },
  ...over,
});

describe('soleFounderOf', () => {
  it.each<[string, EligibilityCandidate[], string | null]>([
    ['the Founder alone', [founder], 'F'],
    ['the Founder and an active sales member', [founder, sales()], null],
    [
      'the Founder and an admin-locked user',
      [founder, sales({ status: 'inactive', lockReason: 'admin' })],
      'F',
    ],
    [
      'the Founder and a user locked after failed sign-ins (still present)',
      [founder, sales({ status: 'inactive', lockReason: 'failed_sign_ins' })],
      null,
    ],
    [
      'the Founder and an active user of another entity',
      [founder, sales({ membership: null })],
      'F',
    ],
    ['a sales user alone', [sales()], null],
    [
      'the Founder alone, narrowed to sales in this entity',
      [{ ...founder, membership: { roleKeys: ['sales'] } }],
      null,
    ],
  ])(
    "F1 names the Founder only when they are the entity's one present member: %s",
    async (_name, list, expected) => {
      const source = { candidates: () => Promise.resolve(list) };
      expect(await soleFounderOf(tx, scope, source)).toBe(expected);
    },
  );
});

describe('withoutSoleFounder', () => {
  it('F2 takes only the sole Founder off the SoD list', () => {
    expect(withoutSoleFounder(['A', 'F', 'B'], 'f')).toEqual(['A', 'B']);
    const list = ['A', 'F'];
    const copy = withoutSoleFounder(list, null);
    expect(copy).toEqual(['A', 'F']);
    expect(copy).not.toBe(list);
  });
});
