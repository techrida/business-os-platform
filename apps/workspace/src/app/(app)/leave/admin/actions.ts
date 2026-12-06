'use server';

import type { ActionState } from '../../settings/action-state';

// Server Actions of Leave > Balances (P7 unit H11): adjust a balance, run accrual.

export async function adjustBalanceAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function runAccrualAction(
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  throw new Error('not implemented');
}
