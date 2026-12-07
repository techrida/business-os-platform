export interface GlFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: Record<string, string>;
  reload?: boolean;
  pending?: boolean;
}
export const initialGlFormState = (key: string): GlFormState => ({ key });
