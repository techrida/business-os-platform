'use server';

import type { ActionState } from '../../action-state';

// Server Actions of Settings > People > Performance templates (P7 unit H24).

export async function createTemplateAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function saveVersionAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function publishVersionAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}
