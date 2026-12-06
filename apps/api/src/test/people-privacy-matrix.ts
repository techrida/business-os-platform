// The "Who sees what" matrix of the People lane as test rows (plan parts/design-people.md, "Who sees what"). Each module
// unit adds its rows with definePrivacyRows and runs them with runPrivacyMatrix; H27 runs them all together.
import { DEFAULT_ROLE_PERMISSIONS, PEOPLE_PROPOSED_GRANTS, type RoleKey } from '@bos/contracts';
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

export function privacyGrants(viewer: PrivacyViewer): Map<string, 'own' | 'all'> {
  void viewer;
  throw new Error('not implemented');
}

export function privacyPrincipal(world: PrivacyWorld, viewer: PrivacyViewer): Principal {
  void [world, viewer];
  throw new Error('not implemented');
}

export function definePrivacyRows<W extends PrivacyWorld>(
  rows: readonly PrivacyMatrixRow<W>[],
): readonly PrivacyMatrixRow<W>[] {
  void rows;
  throw new Error('not implemented');
}

export function runPrivacyMatrix<W extends PrivacyWorld>(
  title: string,
  world: () => W,
  rows: readonly PrivacyMatrixRow<W>[],
): void {
  void [title, world, rows, describe, expect, it];
  throw new Error('not implemented');
}
