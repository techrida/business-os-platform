'use server';

import type { ActionState } from '../../action-state';

export async function createWarehouseAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function updateWarehouseAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function retireWarehouseAction(
  _id: string,
  _expectedVersion: number,
  _idempotencyKey?: string,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function createLocationAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function updateLocationAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function changeLocationStatusAction(
  _warehouseId: string,
  _locationId: string,
  _status: 'active' | 'retired',
  _expectedVersion: number,
  _idempotencyKey?: string,
): Promise<ActionState> {
  throw new Error('not implemented');
}
