import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import {
  definePrivacyRows,
  runPrivacyMatrix,
  type PrivacyOutcome,
  type PrivacyViewer,
  type PrivacyWorld,
} from '../../test/people-privacy-matrix';
import { setUp, type ExpenseApprovalHarness } from './test/approval-harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

interface ExpensePrivacyWorld extends PrivacyWorld {
  harness: ExpenseApprovalHarness;
  claimId: string;
}

let h: ExpenseApprovalHarness | undefined;
let privacyWorld: ExpensePrivacyWorld | undefined;

beforeAll(async () => {
  h = await setUp((options) => drizzle(options));
  const claim = await h.submittedClaim();
  privacyWorld = {
    harness: h,
    scope: h.scope,
    claimId: claim.id,
    userIds: {
      self: h.U.employee,
      manager: h.U.manager,
      hr: h.U.hr,
      finance: h.U.finance,
      accountant: h.U.accountant,
      management: h.U.management,
      founder: h.U.founder,
      other_staff: h.U.other,
    },
  };
});

afterAll(async () => {
  await h?.done();
});

async function probe(
  world: ExpensePrivacyWorld,
  _viewer: PrivacyViewer,
  principal: Principal,
): Promise<PrivacyOutcome> {
  const role = principal.roles[0];
  if (!role) throw new Error('The privacy viewer has no role.');
  return world.harness.requestAs(principal.userId, role, async () => {
    try {
      const claim = await world.harness.claims.get(world.claimId);
      return claim.id === world.claimId ? 'sees' : 'hidden';
    } catch (error) {
      if (
        error instanceof HttpException &&
        (error.getStatus() === 403 || error.getStatus() === 404)
      )
        return 'hidden';
      throw error;
    }
  });
}

const ROWS = definePrivacyRows<ExpensePrivacyWorld>([
  {
    data: 'Expense claims, advances, receipts',
    expect: {
      self: 'sees',
      manager: 'sees',
      hr: 'hidden',
      finance: 'sees',
      accountant: 'sees',
      management: 'sees',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe,
  },
]);

runPrivacyMatrix(
  'expense claim and receipt visibility',
  () => {
    if (!privacyWorld) throw new Error('The expense privacy world was not built.');
    return privacyWorld;
  },
  ROWS,
);
