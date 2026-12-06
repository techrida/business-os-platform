'use server';

import type { ActionState } from '../../settings/action-state';

const todo = (): never => {
  throw new Error('not implemented');
};

export async function createItemAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return Promise.resolve(todo());
}

export async function updateItemAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return Promise.resolve(todo());
}

export async function setItemStatusAction(
  _id: string,
  _action: 'retire' | 'restore',
  _expectedVersion: number,
  _idempotencyKey?: string,
): Promise<ActionState> {
  return Promise.resolve(todo());
}

export async function addPriceAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return Promise.resolve(todo());
}
