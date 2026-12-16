import { Alert } from '@/components/ui/alert';

/**
 * Profile completeness (0985): the warnings a customer or vendor profile shows while the parts KYB needs are
 * missing. Pure item list and one alert box, shared by the customer and vendor detail pages.
 */
export interface ProfileCompletenessInput {
  hasAddress: boolean;
  /** null when the contacts list could not be loaded: unknown, not missing. */
  hasPhone: boolean | null;
  hasEmail: boolean | null;
  /** Vendors only: a domestic vendor needs a PAN/VAT before KYC and approval. */
  panRequired?: boolean;
  hasPan?: boolean;
}

export interface ProfileCompletenessItem {
  key: 'address' | 'phone' | 'email' | 'pan';
  text: string;
}

export function profileCompletenessItems(
  input: ProfileCompletenessInput,
): ProfileCompletenessItem[] {
  const items: ProfileCompletenessItem[] = [];
  if (!input.hasAddress)
    items.push({
      key: 'address',
      text: 'Missing address: add the street address and city.',
    });
  if (input.hasPhone === false)
    items.push({
      key: 'phone',
      text: 'Missing phone number: no phone number is on any contact.',
    });
  if (input.hasEmail === false)
    items.push({
      key: 'email',
      text: 'Missing email: no email address is on any contact.',
    });
  if (input.panRequired === true && input.hasPan === false)
    items.push({
      key: 'pan',
      text: 'Missing PAN/VAT: required before KYC review and approval.',
    });
  return items;
}

/** The warning box at the top of a profile while anything above is missing; nothing when complete. */
export function ProfileCompletenessWarning({
  items,
  editHref,
}: {
  items: readonly ProfileCompletenessItem[];
  editHref?: string | null;
}) {
  if (items.length === 0) return null;
  return (
    <Alert
      tone="warning"
      role="status"
      title="Profile completeness warning"
      actions={editHref ? <a href={editHref}>Edit details</a> : null}
    >
      <p>Some details needed for verification are missing from this profile:</p>
      <ul>
        {items.map((item) => (
          <li key={item.key}>{item.text}</li>
        ))}
      </ul>
    </Alert>
  );
}
