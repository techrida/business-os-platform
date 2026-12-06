'use server';

import type { ActionState } from '../../action-state';

export async function saveRetentionAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}
