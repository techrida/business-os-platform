'use server';

import type { ActionState } from '../../action-state';

// Server Actions of Settings > People > Leave types (P7 unit H11).

export async function createLeaveTypeAction(
  _p: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

/** Also Confirm: a form with no name, paid or sensitive field. */
export async function updateLeaveTypeAction(
  _p: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function addRuleAction(_p: ActionState, _formData: FormData): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function confirmRuleAction(
  _id: string,
  _policyId: string,
  _expectedVersion: number,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function activateLeaveTypeAction(
  _id: string,
  _expectedVersion: number,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function retireLeaveTypeAction(
  _id: string,
  _expectedVersion: number,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function saveYearBasisAction(
  _p: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function openLeaveYearAction(
  _p: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function closeLeaveYearAction(
  _id: string,
  _expectedVersion: number,
): Promise<ActionState> {
  throw new Error('not implemented');
}
