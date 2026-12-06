// Countries for parties, addresses and phone numbers (FX9). One static ISO 3166-1 alpha-2 list, so a country
// selector, a CHECK constraint and a validator all agree on the same 249 codes. Calling codes come from
// libphonenumber-js's `min` metadata; a territory without one (Antarctica, Bouvet Island) gets no dial code.
// This module must not import crm.ts or document-style.ts: document-style imports crm, and crm imports phones.
import { z } from 'zod';
import { getCountryCallingCode, isSupportedCountry } from 'libphonenumber-js/min';

import { ISO_COUNTRIES } from './constants/countries.js';
export { ISO_COUNTRIES, DEFAULT_COUNTRY } from './constants/countries.js';

/** An ISO 3166-1 alpha-2 country code. */
export const CountryCodeSchema = z.enum(ISO_COUNTRIES);
export type CountryCode = z.infer<typeof CountryCodeSchema>;

/** Whether `value` is one of the ISO codes. */
export function isCountryCode(value: string): value is CountryCode {
  return CountryCodeSchema.safeParse(value).success;
}

/** The calling code of `code` without the plus sign (`'977'` for NP), or null for a territory with none (AQ, BV). */
export function countryCallingCode(code: CountryCode): string | null {
  if (!isSupportedCountry(code)) return null;
  return getCountryCallingCode(code);
}

const displayNames = new Map<string, Intl.DisplayNames>();

/** The country's name in `locale` (`'Nepal'`), or the code itself when the runtime has no name for it. */
export function countryName(code: CountryCode, locale = 'en'): string {
  let names = displayNames.get(locale);
  if (names === undefined) {
    names = new Intl.DisplayNames([locale], { type: 'region' });
    displayNames.set(locale, names);
  }
  return names.of(code) ?? code;
}

/** The countries a phone number can belong to (those with a calling code), in ISO order. */
export function countriesWithDialCode(): CountryCode[] {
  return ISO_COUNTRIES.filter((code) => countryCallingCode(code) !== null);
}
