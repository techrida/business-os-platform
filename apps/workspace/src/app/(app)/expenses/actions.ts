'use server';

import type { ExpenseClaimDto, ExpenseClaimLineInput } from '@bos/contracts';

// Server Actions of the claim screens (P7 H14). Each action is its own request, so each reads the session again.

export type ClaimActionResult =
  { ok: true; claim: ExpenseClaimDto } | { ok: false; message: string };

export async function createClaimDraftAction(_input: {
  purpose: string;
  costCenterId: string;
  projectId: string | null;
}): Promise<ClaimActionResult> {
  await Promise.resolve();
  throw new Error('not implemented');
}

export async function saveClaimAction(_input: {
  id: string;
  expectedVersion: number;
  header: { purpose: string; costCenterId: string; projectId: string | null };
  lines: ExpenseClaimLineInput[];
}): Promise<ClaimActionResult> {
  await Promise.resolve();
  throw new Error('not implemented');
}

export async function submitClaimAction(_input: {
  id: string;
  expectedVersion: number;
  key: string;
}): Promise<ClaimActionResult> {
  await Promise.resolve();
  throw new Error('not implemented');
}

export async function cancelClaimAction(_input: {
  id: string;
  expectedVersion: number;
}): Promise<ClaimActionResult> {
  await Promise.resolve();
  throw new Error('not implemented');
}
