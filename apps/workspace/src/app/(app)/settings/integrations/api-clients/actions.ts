'use server';

import type { ActionState } from '../../action-state';
import type { CreateApiClientState } from './state';

export async function createApiClientAction(
  _previous: CreateApiClientState,
  formData: FormData,
): Promise<CreateApiClientState> {
  void formData;
  throw new Error('not implemented');
}

export async function revokeApiClientAction(
  id: string,
  idempotencyKey?: string,
): Promise<ActionState> {
  void id;
  void idempotencyKey;
  throw new Error('not implemented');
}
