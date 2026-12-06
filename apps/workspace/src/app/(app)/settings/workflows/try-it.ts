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
  return facts.filter((f) => f.kind !== 'user');
}

/** Starting values: '' for money, number, percent and text; 'false' for yes-or-no; the first option for a choice. */
export function initialTryItValues(facts: readonly ApprovalFact[]): TryItValues {
  const out: TryItValues = {};
  for (const f of tryItFacts(facts)) {
    out[f.key] =
      f.kind === 'boolean' ? 'false' : f.kind === 'choice' ? (f.options?.[0]?.value ?? '') : '';
  }
  return out;
}

/** The facts to send, or the keys still empty. */
export function tryItPayload(
  facts: readonly ApprovalFact[],
  values: TryItValues,
): { ok: true; facts: Record<string, string | boolean> } | { ok: false; missing: string[] } {
  const missing: string[] = [];
  const out: Record<string, string | boolean> = {};
  for (const f of tryItFacts(facts)) {
    const raw = values[f.key] ?? '';
    if (f.kind === 'boolean') out[f.key] = raw === 'true';
    else if (raw.trim() === '') missing.push(f.key);
    else out[f.key] = raw.trim();
  }
  return missing.length > 0 ? { ok: false, missing } : { ok: true, facts: out };
}

/** "Mina, Ravi", "Mina and 1 other person", "2 people whose names you cannot see", or "No one". */
export function approversText(
  userIds: readonly string[],
  people: Readonly<Record<string, string>>,
): string {
  if (userIds.length === 0) return 'No one';
  const known = userIds.flatMap((id) => (people[id] === undefined ? [] : [people[id]]));
  const unknown = userIds.length - known.length;
  if (unknown === 0) return known.join(', ');
  const word = unknown === 1 ? 'person' : 'people';
  if (known.length === 0) return `${unknown} ${word} whose names you cannot see`;
  return `${known.join(', ')} and ${unknown} other ${word}`;
}

/** "Role: Finance", "Person: Mina", "Group: Reviewers", for one planned step. */
export function planStepTarget(
  step: RoutePlan['steps'][number],
  people: Readonly<Record<string, string>>,
  groupNames: Readonly<Record<string, string>>,
): string {
  if (step.roleKey !== undefined) return `Role: ${roleLabel(step.roleKey)}`;
  if (step.userId !== undefined) return `Person: ${people[step.userId] ?? 'Name unavailable'}`;
  if (step.groupId !== undefined) return `Group: ${groupNames[step.groupId] ?? 'Name unavailable'}`;
  return 'Approver not named';
}
