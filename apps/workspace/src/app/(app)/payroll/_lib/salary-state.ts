export interface SalaryFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: Record<string, string>;
  reload?: boolean;
}

export const initialSalaryFormState = (key: string): SalaryFormState => ({ key });
