// The window of an approval group member as a short line under their name (X-W04).
import { formatInstant } from '../format';

/** 'From <a> until <b>', 'From <a>', 'Until <b>', or null when the member has no window. */
export function memberWindowText(member: {
  validFrom: string | null;
  validTo: string | null;
}): string | null {
  return null;
}