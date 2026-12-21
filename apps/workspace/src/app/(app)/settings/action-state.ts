// What a Server Action hands back to a form. A plain module (no 'use server') because a 'use server'
// file may only export async functions, and Client Components need the type and the initial value.
export interface ActionState {
  status: 'idle' | 'ok' | 'error';
  message: string;
  /**
   * The submitted values, returned on an error. React resets an uncontrolled form after its action
   * finishes, so without these the admin would retype everything after a rejected save. Lists are
   * comma-joined.
   */
  fields?: Record<string, string>;
  fieldErrors?: Record<string, string>;
  /**
   * The save lost a race (someone else saved first) and the message says so in its own words. The
   * card then offers a Reload without matching the wording (see `isStaleState`).
   */
  stale?: boolean;
  createdId?: string;
}

export const IDLE: ActionState = { status: 'idle', message: '' };

export const ok = (message: string): ActionState => ({ status: 'ok', message });
export const fail = (message: string, fields?: Record<string, string>): ActionState =>
  fields ? { status: 'error', message, fields } : { status: 'error', message };

/** Shared shape for settings forms that rotate an idempotency key in React action state. */
export interface KeyedFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: Record<string, string>;
  reload?: boolean;
}

/** A trimmed text field from FormData; a file or missing value counts as empty. */
export function trimmedField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** HTTP status carried by an API error object, or null when absent. */
export function errorStatus(error: unknown): number | null {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    return typeof error.status === 'number' ? error.status : null;
  }
  return null;
}
