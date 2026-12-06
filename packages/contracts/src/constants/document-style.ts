// Moved from `document-style.ts` so client files can read them without the zod schemas; that file re-exports them.
import type { DocumentLayout, NumberSystemsSetting, TermPresetKind } from '../document-style.js';

export const DOCUMENT_LAYOUT_LABELS: Record<DocumentLayout, { name: string; hint: string }> = {
  banded: { name: 'Banded', hint: 'Colour band across the top, details beside the client' },
  'duo-cards': { name: 'Two cards', hint: 'From and To in side-by-side cards' },
  ledger: { name: 'Ledger', hint: 'Bordered table with boxed totals' },
  'side-labels': { name: 'Side labels', hint: 'Labelled blocks down the left edge' },
  tinted: { name: 'Tinted header', hint: 'Soft tinted header and totals' },
};

/** NPR and INR write lakh/crore; USD writes thousand/million: what the app did before the setting existed. */
export const DEFAULT_NUMBER_SYSTEMS: NumberSystemsSetting = {
  NPR: 'south_asian',
  INR: 'south_asian',
  USD: 'international',
};

export const TERM_PRESET_KIND_LABELS: Record<TermPresetKind, string> = {
  payment_terms: 'Payment terms',
  terms_conditions: 'Terms and conditions',
  scope: 'Scope',
  assumptions: 'Assumptions',
  exclusions: 'Exclusions',
  delivery_timeline: 'Delivery timeline',
};
