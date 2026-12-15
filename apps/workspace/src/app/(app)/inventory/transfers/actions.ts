'use server';

import type { ActionState } from '../../procurement/orders/_lib/state';

function notImplemented(): never {
  throw new Error('not implemented');
}

export async function createStockTransferAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  notImplemented();
}

export async function dispatchStockTransferAction(
  _id: string,
  _expectedVersion: number,
  _dispatchedOn: string,
  _idempotencyKey: string,
): Promise<ActionState> {
  notImplemented();
}

export async function receiveStockTransferAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  notImplemented();
}

export async function cancelStockTransferAction(
  _id: string,
  _expectedVersion: number,
  _idempotencyKey: string,
): Promise<ActionState> {
  notImplemented();
}
