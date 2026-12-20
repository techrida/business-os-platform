import type { ContactErrors, PartyErrors } from './forms';

/** What the new-party form gets back from its server action. */
export interface PartyFormState {
  errors: PartyErrors;
  /** A refusal that is not about one field (403, 409, 5xx or a lost connection). */
  error?: string;
  /** The page is out of date: offer a reload instead of a retry. */
  reload?: boolean;
}

/** What a contact create/edit form gets back. `savedCount` rises on each success and resets the form. */
export interface ContactFormState {
  errors: ContactErrors;
  error?: string;
  /** A short confirmation, such as "Contact saved." */
  saved?: string;
  savedCount: number;
  reload?: boolean;
}

/** What the attach-role action gets back. */
export interface RoleFormState {
  saved?: string;
  error?: string;
}
