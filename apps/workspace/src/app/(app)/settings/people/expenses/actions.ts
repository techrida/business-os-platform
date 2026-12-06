'use server';

import type { ActionState } from '../../action-state';

// Server Actions of Settings > People > Expenses. The section permission is re-checked on every action because each
// one is its own request, apart from the page that rendered the form.

export async function createCategoryAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  await Promise.resolve();
  throw new Error('not implemented');
}

export async function updateCategoryAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  await Promise.resolve();
  throw new Error('not implemented');
}

export async function createLimitAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  await Promise.resolve();
  throw new Error('not implemented');
}

export async function updateLimitAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  await Promise.resolve();
  throw new Error('not implemented');
}

export async function saveBandsAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  await Promise.resolve();
  throw new Error('not implemented');
}
