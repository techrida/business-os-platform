export interface OpeningFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: Record<string, string>;
  reload?: boolean;
}

export const initialOpeningState = (key: string): OpeningFormState => ({ key });
