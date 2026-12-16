export interface PayrollRunFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: Record<string, string>;
  reload?: boolean;
}

export const initialPayrollRunFormState = (key: string): PayrollRunFormState => ({ key });
