export interface PeriodFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: Record<string, string>;
  reload?: boolean;
}

export const initialPeriodFormState = (key: string): PeriodFormState => ({ key });
