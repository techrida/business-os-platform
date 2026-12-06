import type { ApprovalFact, RoutePlan } from '@bos/contracts';

import { roleLabel } from './labels';

/** What the Try it panel sends to its Server Action. */
export interface TryItRequest {
  documentType: string;
  /** The saved version to try. */
  version: number;
  /** The version in use, tried beside it for comparison; null when none is published. */
  publishedVersion: number | null;
  facts: Record<string, string | boolean>;
}

export interface TryItRun {
  version: number;
  /** True for the published version. */
  inUse: boolean;
  plan: RoutePlan;
}

export type TryItResult = { ok: true; runs: TryItRun[] } | { ok: false; message: string };

/** The typed text per fact key; a yes-or-no fact holds 'true' or 'false'. */
export type TryItValues = Record<string, string>;

/** The facts Try it asks for: every fact except people (kind `user`), in list order. */
export function tryItFacts(facts: readonly ApprovalFact[]): ApprovalFact[] {
  void facts;
  throw new Error('not implemented');
}

/** Starting values: '' for money, number, percent and text; 'false' for yes-or-no; the first option for a choice. */
export function initialTryItValues(facts: readonly ApprovalFact[]): TryItValues {
  void facts;
  throw new Error('not implemented');
}

/** The facts to send, or the keys still empty. */
export function tryItPayload(
  facts: readonly ApprovalFact[],
  values: TryItValues,
): { ok: true; facts: Record<string, string | boolean> } | { ok: false; missing: string[] } {
  void facts;
  void values;
  throw new Error('not implemented');
}

/** "Mina, Ravi", "Mina and 1 other person", "2 people whose names you cannot see", or "No one". */
export function approversText(
  userIds: readonly string[],
  people: Readonly<Record<string, string>>,
): string {
  void userIds;
  void people;
  throw new Error('not implemented');
}

/** "Role: Finance", "Person: Mina", "Group: Reviewers", for one planned step. */
export function planStepTarget(
  step: RoutePlan['steps'][number],
  people: Readonly<Record<string, string>>,
  groupNames: Readonly<Record<string, string>>,
): string {
  void step;
  void people;
  void groupNames;
  void roleLabel;
  throw new Error('not implemented');
}
