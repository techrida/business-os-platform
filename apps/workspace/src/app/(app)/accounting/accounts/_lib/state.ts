/** What every chart of accounts action hands back to its form. */
export interface GlFormState {
  /** The idempotency key the next submit will use. Rotated after a success or a definite refusal. */
  key: string;
  done?: boolean;
  /** A refusal that is not about one field. */
  error?: string;
  errors?: Record<string, string>;
  /** The page is out of date: offer a reload instead of a retry. */
  reload?: boolean;
  /** The change was stored and waits for a second Finance person. */
  pending?: boolean;
}

export const initialGlFormState = (key: string): GlFormState => ({ key });
