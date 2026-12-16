export interface EmployeeFormState {
  key: string;
  errors: Record<string, string>;
  error?: string;
  reload?: boolean;
}

export const initialEmployeeFormState = (key: string): EmployeeFormState => ({ key, errors: {} });

/** ActionState.message used when a sensitive write needs a fresh sign-in. */
export const STEP_UP_MESSAGE = 'STEP_UP';
