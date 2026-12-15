import type { FieldErrors } from './forms';

export interface ManualJournalFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: FieldErrors;
  reload?: boolean;
  id?: string;
}

export const initialManualJournalFormState = (key: string): ManualJournalFormState => ({ key });
