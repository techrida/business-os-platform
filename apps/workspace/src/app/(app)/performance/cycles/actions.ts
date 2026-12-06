'use server';

import type { ActionState } from '@/app/(app)/settings/action-state';

// Server Actions of Performance > Cycles (P7 unit H24).

export async function createCycleAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function updateCycleAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function addParticipantAction(_formData: FormData): Promise<void> {
  throw new Error('not implemented');
}

export async function addEveryoneAction(_formData: FormData): Promise<void> {
  throw new Error('not implemented');
}

export async function removeParticipantAction(_formData: FormData): Promise<void> {
  throw new Error('not implemented');
}

export async function moveCycleAction(_formData: FormData): Promise<void> {
  throw new Error('not implemented');
}
