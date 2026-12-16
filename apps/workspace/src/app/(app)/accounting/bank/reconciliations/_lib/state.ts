export interface ReconciliationFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: Record<string, string>;
  reload?: boolean;
}

export const initialReconciliationFormState = (key: string): ReconciliationFormState => ({ key });
