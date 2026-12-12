'use server';

import type { ActionState } from '../../action-state';

export async function addConnectionAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function testConnectionAction(_id: string): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function disableConnectionAction(
  _id: string,
  _version: number,
  _idempotencyKey?: string,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function retryCallAction(
  _connectionId: string,
  _callId: string,
  _idempotencyKey?: string,
): Promise<ActionState> {
  throw new Error('not implemented');
}
