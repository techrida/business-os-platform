// Who sees a check-in's coordinates and selfie (P7 H18, test V1; AC-8).
// The policy reads the seeded row through Postgres and applies the real `attendance.location.read` permission.
import 'reflect-metadata';

import { afterAll, beforeAll } from 'vitest';

import {
  definePrivacyRows,
  PRIVACY_VIEWERS,
  runPrivacyMatrix,
  type PrivacyOutcome,
  type PrivacyViewer,
  type PrivacyWorld,
} from '../../../test/people-privacy-matrix';
import { checkinsWorld, type CheckinsWorld } from './test/checkins-world';

interface CheckinPrivacyWorld extends PrivacyWorld {
  checkins: CheckinsWorld;
  checkinId: string;
}

let checkins: CheckinsWorld | undefined;
let matrixWorld: CheckinPrivacyWorld | undefined;

beforeAll(async () => {
  checkins = await checkinsWorld();
  const row = await checkins.insertCheckin(checkins.scopeA1, checkins.employees.e1);
  const users: Record<PrivacyViewer, string> = {
    self: checkins.users.self,
    manager: checkins.users.manager,
    hr: checkins.users.hr,
    finance: checkins.users.finance,
    accountant: checkins.users.accountant,
    management: checkins.users.management,
    founder: checkins.users.founder,
    other_staff: checkins.users.other,
  };
  matrixWorld = {
    scope: checkins.scopeA1,
    userIds: users,
    checkins,
    checkinId: row.id,
  };
});

afterAll(async () => {
  await checkins?.close();
});

const ROWS = definePrivacyRows<CheckinPrivacyWorld>([
  {
    data: 'Check-in coordinates and selfie',
    expect: {
      self: 'sees',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    async probe(world, _viewer, principal): Promise<PrivacyOutcome> {
      const resource = await world.checkins.asCaller(principal, () =>
        world.checkins.policy.resource(world.scope, world.checkinId),
      );
      return resource === null ? 'hidden' : 'sees';
    },
  },
]);

runPrivacyMatrix('check-in coordinates and selfie', () => {
  if (matrixWorld === undefined) throw new Error('check-in privacy world was not built');
  return matrixWorld;
}, ROWS);
