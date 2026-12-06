// The "Who sees what" matrix of the People lane as test rows (plan parts/design-people.md, "Who sees what"). Each module
// unit adds its rows with definePrivacyRows and runs them with runPrivacyMatrix; H27 runs them all together.
import {
  DEFAULT_ROLE_PERMISSIONS,
  PEOPLE_PROPOSED_GRANTS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../platform/authz/can';
import type { TxScope } from '../platform/db/tx';

export const PRIVACY_VIEWERS = [
  'self',
  'manager',
  'hr',
  'finance',
  'accountant',
  'management',
  'founder',
  'other_staff',
] as const;
export type PrivacyViewer = (typeof PRIVACY_VIEWERS)[number];
export type PrivacyOutcome = 'sees' | 'hidden';

/** The role whose default grants (plus PEOPLE_PROPOSED_GRANTS) a viewer holds. */
export const PRIVACY_VIEWER_ROLES: Readonly<Record<PrivacyViewer, RoleKey>> = {
  self: 'operations_officer',
  manager: 'operations_officer',
  hr: 'hr',
  finance: 'finance',
  accountant: 'accountant',
  management: 'management',
  founder: 'founder',
  other_staff: 'operations_officer',
};

/** What every matrix test builds in beforeAll: one entity and one real app.users row per viewer. */
export interface PrivacyWorld {
  scope: TxScope;
  userIds: Readonly<Record<PrivacyViewer, string>>;
}

export interface PrivacyMatrixRow<W extends PrivacyWorld> {
  /** The row name of "Who sees what", word for word. */
  data: string;
  /** Expected outcome per viewer; a viewer left out is not checked by this row (another unit adds it). */
  expect: Partial<Record<PrivacyViewer, PrivacyOutcome>>;
  /** Reads the data as `principal` and says whether it came back. */
  probe(world: W, viewer: PrivacyViewer, principal: Principal): Promise<PrivacyOutcome>;
}

export function privacyGrants(viewer: PrivacyViewer): Map<Permission, Scope> {
  const role = PRIVACY_VIEWER_ROLES[viewer];
  const grants = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role]) as [Permission, Scope][]);
  for (const [permission, scope] of Object.entries(PEOPLE_PROPOSED_GRANTS[role] ?? {}) as [
    Permission,
    Scope,
  ][]) {
    grants.set(permission, scope);
  }
  return grants;
}

export function privacyPrincipal(world: PrivacyWorld, viewer: PrivacyViewer): Principal {
  return {
    userId: world.userIds[viewer],
    zitadelUserId: `z-${viewer}`,
    ...world.scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [PRIVACY_VIEWER_ROLES[viewer]],
    departmentId: null,
    status: 'active',
    grants: privacyGrants(viewer),
  } satisfies Principal;
}

export function definePrivacyRows<W extends PrivacyWorld>(
  rows: readonly PrivacyMatrixRow<W>[],
): readonly PrivacyMatrixRow<W>[] {
  const seen = new Set<string>();
  const viewers: ReadonlySet<string> = new Set(PRIVACY_VIEWERS);
  for (const { data, expect: expected } of rows) {
    if (seen.has(data)) throw new Error(`privacy row listed twice: ${data}`);
    seen.add(data);
    const keys = Object.keys(expected);
    if (keys.length === 0) throw new Error(`privacy row has no expectation: ${data}`);
    for (const key of keys) {
      if (!viewers.has(key)) throw new Error(`unknown viewer ${key} in ${data}`);
    }
  }
  return rows;
}

export function runPrivacyMatrix<W extends PrivacyWorld>(
  title: string,
  world: () => W,
  rows: readonly PrivacyMatrixRow<W>[],
): void {
  // `world` is a function: the world is built in beforeAll, after the tests are registered.
  describe(title, () => {
    for (const row of rows) {
      for (const viewer of PRIVACY_VIEWERS) {
        const outcome = row.expect[viewer];
        if (outcome === undefined) continue;
        it(`${row.data}: ${viewer} ${outcome}`, async () => {
          const w = world();
          expect(await row.probe(w, viewer, privacyPrincipal(w, viewer))).toBe(outcome);
        });
      }
    }
  });
}
