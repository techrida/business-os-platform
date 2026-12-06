// The window of an approval group member as a short line under their name (X-W04).
import { formatInstant } from '../format';

/** 'From <a> until <b>', 'From <a>', 'Until <b>', or null when the member has no window. */
export function memberWindowText(member: {
  validFrom: string | null;
  validTo: string | null;
}): string | null {
  const { validFrom, validTo } = member;
  if (validFrom === null) return validTo === null ? null : `Until ${formatInstant(validTo)}`;
  if (validTo === null) return `From ${formatInstant(validFrom)}`;
  return `From ${formatInstant(validFrom)} until ${formatInstant(validTo)}`;
}
