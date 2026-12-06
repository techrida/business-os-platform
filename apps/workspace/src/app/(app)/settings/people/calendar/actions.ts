'use server';

import type { ActionState } from '../../action-state';

export async function saveWeekendRuleAction(_previous: ActionState, _formData: FormData): Promise<ActionState> {
  throw new Error('not implemented');
}
export async function createHolidayAction(_previous: ActionState, _formData: FormData): Promise<ActionState> {
  throw new Error('not implemented');
}
export async function deleteHolidayAction(_id: string, _expectedVersion: number): Promise<ActionState> {
  throw new Error('not implemented');
}
export async function publishHolidayYearAction(_bsYear: number): Promise<ActionState> {
  throw new Error('not implemented');
}
