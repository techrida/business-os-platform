export interface PayrollActionFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: Record<string, string>;
  reload?: boolean;
}

export const initialPayrollActionFormState = (key: string): PayrollActionFormState => ({ key });
