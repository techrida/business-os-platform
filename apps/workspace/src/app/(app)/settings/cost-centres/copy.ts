// Limits and fixed sentences shared by the cost centre actions, forms and tests. A plain module because a
// 'use server' file may only export async functions.

export const COST_CENTRE_CODE_MAX = 50;
export const COST_CENTRE_NAME_MAX = 200;

/** Shown under Code when the API answers 409 to a new cost centre. */
export const DUPLICATE_CODE_MESSAGE = 'That code is already used';

/** What deactivating keeps working, said in the confirmation dialog. */
export const DEACTIVATE_KEEPS_WORKING =
  'It is no longer offered on new purchase requests. Requests that already use it keep showing its name. You can activate it again later.';
