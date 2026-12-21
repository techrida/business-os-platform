import {
  CreateCustomerBodySchema,
  CreatePartyContactBodySchema,
  CUSTOMER_RELATIONSHIPS,
  CURRENCIES,
  CustomerFieldsSchema,
  DEFAULT_COUNTRY,
  MAX_PARTY_EMAILS,
  MAX_PARTY_PHONES,
  nepalPanProblem,
  PARTY_KINDS,
  WebsiteSchema,
  type CreateCustomerBody,
  type CreatePartyContactBody,
  type CustomerDto,
  type PartyKind,
  type UpdateCustomerBody,
} from '@bos/contracts';

import { postedEmailRowIndexes, rawEmailRows } from '@/components/ui/email-rows';
import { postedPhoneRowIndexes, rawPhoneRows } from '@/components/ui/phone-rows';

/**
 * Pure helpers for the customer and contact forms: read what was typed, check it with the
 * contracts' schemas, and word every refusal for a person. No server code, so a test or a Client
 * Component can use it. The server action is the real gate; the browser's checks are a courtesy.
 */

export type FieldErrors<K extends string> = Partial<Record<K, string>>;

/**
 * Refusals about a person's phone list. `phones` is about the list as a whole (no primary, too many
 * numbers); `phoneRows[i]` is about the row the form posted at position `i` (its original index, so
 * blank rows that were skipped do not shift the errors onto the wrong row).
 */
export interface PhoneErrors {
  phones?: string;
  phoneRows?: (string | undefined)[];
}

/** Refusals about a person's email list, worded like the phone list's. */
export interface EmailErrors {
  emails?: string;
  emailRows?: (string | undefined)[];
}

/** One phone row a form posted (`<name>.<i>.number|country|label|isPrimary`), blank rows left out. */
export interface PhoneRow {
  country: string;
  e164: string;
  label?: string;
  isPrimary: boolean;
  /** The row's position in the form, for putting a refusal back on the right row. */
  index: number;
}

/** One email row a form posted (`<name>.<i>.email|label|isPrimary`), blank rows left out. */
export interface EmailRow {
  email: string;
  label?: string;
  isPrimary: boolean;
  /** The row's position in the form, for putting a refusal back on the right row. */
  index: number;
}

/**
 * A phone with the punctuation people type removed: spaces, hyphens, dots and brackets. It never
 * guesses a country code: "9812345678" stays as typed and is refused with an example, because a
 * wrong guess would store someone else's number.
 */
export function normalizePhone(raw: string): string {
  return raw.replace(/[\s().-]+/g, '');
}

/**
 * The phone rows `PhoneListInput name={name}` posted, in row order. A row with no number is left out
 * (an untouched blank row is not a phone). When no remaining row is marked primary, the first one is,
 * as the list itself does: the primary radio may sit on a blank row that was just skipped.
 */
export function readPhoneRows(form: FormData, name: string): PhoneRow[] {
  const rows: PhoneRow[] = [];
  for (const posted of rawPhoneRows(form, name, { rows: postedPhoneRowIndexes(form, name) })) {
    const e164 = normalizePhone(posted.number);
    if (e164 === '') continue;
    rows.push({
      country: posted.country.toUpperCase(),
      e164,
      ...(posted.label !== '' ? { label: posted.label } : {}),
      isPrimary: posted.isPrimary,
      index: posted.row,
    });
  }
  const first = rows[0];
  if (first !== undefined && !rows.some((row) => row.isPrimary)) first.isPrimary = true;
  return rows;
}

/** The rows as the contract's `phones` list. */
function phonesBody(rows: readonly PhoneRow[]): Record<string, unknown>[] {
  return rows.map((row) => ({
    country: row.country,
    e164: row.e164,
    ...(row.label !== undefined ? { label: row.label } : {}),
    isPrimary: row.isPrimary,
  }));
}

/** The email rows `EmailListInput name={name}` posted, in row order, first primary when none is marked. */
export function readEmailRows(form: FormData, name: string): EmailRow[] {
  const rows: EmailRow[] = [];
  for (const posted of rawEmailRows(form, name, { rows: postedEmailRowIndexes(form, name) })) {
    const email = posted.email.trim();
    if (email === '') continue;
    rows.push({
      email,
      ...(posted.label !== '' ? { label: posted.label.toLowerCase() } : {}),
      isPrimary: posted.isPrimary,
      index: posted.row,
    });
  }
  const first = rows[0];
  if (first !== undefined && !rows.some((row) => row.isPrimary)) first.isPrimary = true;
  return rows;
}

/** The rows as the contract's `emails` list. */
function emailsBody(rows: readonly EmailRow[]): Record<string, unknown>[] {
  return rows.map((row) => ({
    email: row.email,
    ...(row.label !== undefined ? { label: row.label } : {}),
    isPrimary: row.isPrimary,
  }));
}

const sentence = (message: string): string => {
  const s = message.trim();
  if (s === '') return s;
  const capital = `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
};

/** A row refusal in words: the contracts' messages, as sentences, with the technical one replaced. */
function rowMessage(field: PropertyKey | undefined, message: string): string {
  if (field === 'country') return "Choose this number's country from the list.";
  if (field === 'label') return 'Choose a label from the list, or no label.';
  if (/E\.164/.test(message)) {
    return 'Enter the whole number with its country code, for example +9779812345678.';
  }
  if (/listed twice/.test(message)) return 'This number is already listed.';
  return sentence(message);
}

/** A row email refusal in words. */
function emailRowMessage(field: PropertyKey | undefined, message: string): string {
  if (field === 'label') return 'Choose a label from the list, or no label.';
  if (/listed twice/.test(message)) return 'This email is already listed.';
  if (/email/i.test(message) || /invalid/i.test(message)) {
    return 'Enter an email address like name@company.com.';
  }
  return sentence(message);
}

/**
 * Puts one phone issue (its path starts after `phones`) on `errors`. `rest[0]` is the position in
 * the list that was checked, which is the position in `rows`.
 */
function addPhoneIssue(
  errors: PhoneErrors,
  rows: readonly PhoneRow[],
  rest: readonly PropertyKey[],
  issue: { code?: string; message: string },
): void {
  const [at, field] = rest;
  const row = typeof at === 'number' ? rows[at] : undefined;
  if (row === undefined) {
    errors.phones ??=
      issue.code === 'too_big'
        ? `Add up to ${MAX_PARTY_PHONES} numbers.`
        : sentence(issue.message || 'Check the phone numbers.');
    return;
  }
  const list = errors.phoneRows ?? [];
  list[row.index] ??= rowMessage(field, issue.message);
  errors.phoneRows = Array.from({ length: list.length }, (_, i) => list[i]);
}

/** Puts one email issue (its path starts after `emails`) on `errors`. */
function addEmailIssue(
  errors: EmailErrors,
  rows: readonly EmailRow[],
  rest: readonly PropertyKey[],
  issue: { code?: string; message: string },
): void {
  const [at, field] = rest;
  const row = typeof at === 'number' ? rows[at] : undefined;
  if (row === undefined) {
    errors.emails ??=
      issue.code === 'too_big'
        ? `Add up to ${MAX_PARTY_EMAILS} email addresses.`
        : sentence(issue.message || 'Check the email addresses.');
    return;
  }
  const list = errors.emailRows ?? [];
  list[row.index] ??= emailRowMessage(field, issue.message);
  errors.emailRows = Array.from({ length: list.length }, (_, i) => list[i]);
}

/** The words for a PAN that does not suit the party's country. */
function panMessage(country: string): string {
  return country === 'NP'
    ? 'A Nepal PAN is 9 digits, for example 301234567.'
    : 'Use 5 to 20 letters, digits or hyphens, for example 301234567.';
}

const clean = (v: string): string => v.trim();
const blankToUndefined = (v: string): string | undefined => (v === '' ? undefined : v);

/** Q-4: the legal kind derived from the country when left blank. */
export function derivedKind(country: string): PartyKind {
  return country !== 'NP' ? 'foreign' : 'company';
}

const INVALID_KIND = `Choose one of: ${PARTY_KINDS.join(', ')}.`;

/** Q-4: why the kind and country disagree, or null when they agree. */
export function kindProblem(kind: string, country: string): string | null {
  if (!(PARTY_KINDS as readonly string[]).includes(kind)) return INVALID_KIND;
  if (kind === 'foreign' && country === 'NP')
    return 'A foreign organization cannot have country Nepal.';
  if (kind !== 'foreign' && country !== 'NP') return 'An organization outside Nepal is foreign.';
  return null;
}

/** Half an address is refused with words on the missing field; both blank is no address. */
function addressErrors(values: { line: string; city: string }): { line?: string; city?: string } {
  const errors: { line?: string; city?: string } = {};
  if (values.line !== '' && values.city === '')
    errors.city = 'Enter the city too, or clear the address.';
  else if (values.line === '' && values.city !== '')
    errors.line = 'Enter the street address too, or clear the city.';
  if (values.line.length > 500) errors.line = 'Enter the address, up to 500 characters.';
  if (values.city.length > 100) errors.city = 'Enter the city, up to 100 characters.';
  return errors;
}

// ---------------------------------------------------------------------------------------------
// Customer
// ---------------------------------------------------------------------------------------------

export const KIND_LABEL: Record<(typeof PARTY_KINDS)[number], string> = {
  company: 'Company',
  proprietor: 'Proprietor',
  foreign: 'Foreign',
};

export interface CustomerValues {
  legalName: string;
  website: string;
  /** The organization's legal kind (S-3): company, proprietor or foreign. */
  kind: string;
  panVatNo: string;
  industry: string;
  relationship: string;
  defaultCurrency: string;
  /** The street lines (`address.line`) and city (`address.city`); both blank or both filled. */
  line: string;
  city: string;
  /** The customer's country (posted as `address.country`). Its PAN rule follows it. */
  country: string;
  /**
   * The first contact, asked for on create only (the edit form leaves these blank and never sends
   * them). Its emails are posted as `contactEmails` rows (`readEmailRows`) and its phones as
   * `contactPhones` rows (`readPhoneRows`).
   */
  contactName: string;
  contactTitle: string;
  contactCountry: string;
}
export type CustomerField = keyof CustomerValues;
export type CustomerErrors = FieldErrors<CustomerField> & PhoneErrors & EmailErrors;

export const EMPTY_CUSTOMER_VALUES: CustomerValues = {
  legalName: '',
  website: '',
  kind: derivedKind(DEFAULT_COUNTRY),
  panVatNo: '',
  industry: '',
  relationship: 'prospect',
  defaultCurrency: '',
  line: '',
  city: '',
  country: DEFAULT_COUNTRY,
  contactName: '',
  contactTitle: '',
  contactCountry: DEFAULT_COUNTRY,
};

export const CUSTOMER_FIELDS = Object.keys(EMPTY_CUSTOMER_VALUES) as CustomerField[];

/** Longest allowed text per field, from the contract. */
const MAX: Partial<Record<CustomerField, number>> = {
  legalName: 200,
  website: 300,
  industry: 100,
  line: 500,
  city: 100,
  contactName: 200,
  contactTitle: 100,
};

const REQUIRED: Partial<Record<CustomerField, string>> = {
  legalName: "Enter the company's legal name.",
  country: "Choose the company's country.",
  contactName: "Enter the main contact's full name.",
  contactCountry: "Choose the main contact's country.",
};

const INVALID: Record<CustomerField, string> = {
  legalName: "Enter the company's legal name.",
  website: 'Enter a website address like example.com or https://example.com.',
  kind: INVALID_KIND,
  panVatNo: 'Use 5 to 20 letters, digits or hyphens, for example 301234567.',
  industry: 'Enter the industry in words.',
  relationship: `Choose one of: ${CUSTOMER_RELATIONSHIPS.join(', ')}.`,
  defaultCurrency: `Choose one of: ${CURRENCIES.join(', ')}.`,
  line: 'Enter the address.',
  city: 'Enter the city.',
  country: 'Choose a country from the list.',
  contactName: "Enter the contact's full name, up to 200 characters.",
  contactTitle: 'Use up to 100 characters for the job title.',
  contactCountry: 'Choose a country from the list.',
};

/** A contract path under `contact` (the first contact) and the form field it belongs to. */
const CONTACT_PATH: Record<string, CustomerField> = {
  fullName: 'contactName',
  title: 'contactTitle',
  country: 'contactCountry',
};

/** What a person typed, tidied: trimmed and the countries in capitals. A blank kind derives from the country. */
export function tidyCustomerValues(raw: Partial<CustomerValues>): CustomerValues {
  const out = { ...EMPTY_CUSTOMER_VALUES };
  for (const key of CUSTOMER_FIELDS) out[key] = clean(raw[key] ?? '');
  out.country = out.country.toUpperCase();
  out.contactCountry = out.contactCountry.toUpperCase();
  out.kind = out.kind.toLowerCase();
  if (out.kind === '') out.kind = derivedKind(out.country);
  return out;
}

/** The form values of a saved customer, for the edit form. `kind` comes from the unified party. */
export function valuesOfCustomer(
  c: CustomerDto,
  kind: PartyKind = derivedKind(c.country),
): CustomerValues {
  return {
    legalName: c.legalName,
    website: c.website ?? '',
    kind,
    panVatNo: c.panVatNo ?? '',
    industry: c.industry ?? '',
    relationship: c.relationship,
    defaultCurrency: c.defaultCurrency ?? '',
    line: c.address?.line ?? '',
    city: c.address?.city ?? '',
    country: c.country,
    contactName: '',
    contactTitle: '',
    contactCountry: c.country,
  };
}

/** The first contact of a new customer. Blank optional fields are left out. */
function firstContactBody(
  v: CustomerValues,
  phones: readonly PhoneRow[],
  emails: readonly EmailRow[],
): Record<string, unknown> {
  return {
    fullName: v.contactName,
    country: v.contactCountry,
    phones: phonesBody(phones),
    emails: emailsBody(emails),
    title: blankToUndefined(v.contactTitle),
  };
}

/** The contract body for these values. Blank optional fields are left out (the schema rejects ''). */
function customerBody(v: CustomerValues): Record<string, unknown> {
  return {
    legalName: v.legalName,
    website: blankToUndefined(v.website),
    panVatNo: blankToUndefined(v.panVatNo),
    industry: blankToUndefined(v.industry),
    relationship: v.relationship,
    defaultCurrency: blankToUndefined(v.defaultCurrency),
    country: v.country,
    ...(v.line !== '' && v.city !== '' ? { address: { line: v.line, city: v.city } } : {}),
  };
}

/** The contract path's form field, or a phone/email issue (put straight on `errors`). */
function customerFieldOf(
  path: readonly PropertyKey[],
): CustomerField | 'phones' | 'emails' | undefined {
  const [first, second] = path;
  if (first === 'address') return second === 'city' ? 'city' : 'line';
  if (first === 'contact') {
    if (second === 'phones') return 'phones';
    if (second === 'emails' || second === 'email') return 'emails';
    // A missing contact object is reported on its first required field.
    return typeof second === 'string' ? CONTACT_PATH[second] : 'contactName';
  }
  return typeof first === 'string' && (CUSTOMER_FIELDS as string[]).includes(first)
    ? (first as CustomerField)
    : undefined;
}

function customerErrors(
  values: CustomerValues,
  phones: readonly PhoneRow[],
  emails: readonly EmailRow[],
  issues: readonly { path: PropertyKey[]; code?: string; message: string }[],
): CustomerErrors {
  const errors: CustomerErrors = { ...addressErrors(values) };
  if (values.country !== '') {
    const kind = kindProblem(values.kind, values.country);
    if (kind !== null) errors.kind = kind;
  }
  for (const issue of issues) {
    const field = customerFieldOf(issue.path);
    if (field === 'phones') {
      addPhoneIssue(errors, phones, issue.path.slice(2), issue);
      continue;
    }
    if (field === 'emails') {
      addEmailIssue(errors, emails, issue.path.slice(2), issue);
      continue;
    }
    if (field === undefined || errors[field]) continue;
    const value = values[field];
    const max = MAX[field];
    errors[field] =
      value === '' && REQUIRED[field]
        ? REQUIRED[field]
        : field === 'panVatNo'
          ? panMessage(values.country)
          : field === 'website' && value !== ''
            ? INVALID.website
            : field === 'kind'
              ? INVALID.kind
              : max !== undefined && value.length > max
                ? `Use ${max} characters or fewer.`
                : INVALID[field];
  }
  // The website is normalised by the contract: check it here too so the message is in plain words.
  if (
    !errors.website &&
    values.website !== '' &&
    !WebsiteSchema.safeParse(values.website).success
  ) {
    errors.website = INVALID.website;
  }
  // The PAN rule follows the country: checked here too, so it shows alongside other refusals.
  if (!errors.panVatNo && nepalPanProblem(values.country, blankToUndefined(values.panVatNo))) {
    errors.panVatNo = panMessage(values.country);
  }
  return errors;
}

export type CreateCustomerParse =
  { ok: true; data: CreateCustomerBody; kind: PartyKind } | { ok: false; errors: CustomerErrors };

/**
 * Checks the create form, first contact, its phones (`readPhoneRows`) and emails (`readEmailRows`)
 * against `CreateCustomerBodySchema`. Legal name and the first contact's full name are required
 * (Q-2); address, contact email and phones may be left blank. `kind` is returned beside the body
 * because the customer create route derives it and the unified party route sets the chosen kind.
 */
export function parseCreateCustomer(
  raw: CustomerValues,
  phones: readonly PhoneRow[] = [],
  emails: readonly EmailRow[] = [],
): CreateCustomerParse {
  const values = tidyCustomerValues(raw);
  const parsed = CreateCustomerBodySchema.safeParse({
    ...customerBody(values),
    contact: firstContactBody(values, phones, emails),
  });
  const errors = customerErrors(values, phones, emails, parsed.success ? [] : parsed.error.issues);
  if (parsed.success && Object.keys(errors).length === 0) {
    return { ok: true, data: parsed.data, kind: values.kind as PartyKind };
  }
  return { ok: false, errors };
}

export type PartyEdit = { kind?: PartyKind; website?: null };

export type UpdateCustomerParse =
  | { ok: true; data: UpdateCustomerBody; party?: PartyEdit }
  | { ok: false; errors: CustomerErrors }
  | { ok: false; nothingChanged: true };

const CANNOT_CLEAR = 'This cannot be cleared yet. Enter a new value, or put back the old one.';

/**
 * Checks the edit form and keeps only what changed, plus `expectedVersion` (the version the person opened).
 * The address is optional: both blank clears it (`address: null`), both filled sends the address and country.
 * Website clearing and a kind change go through the unified party route (`party`), because the customer route
 * has no nullable website and does not accept `kind`. The PAN is checked against the country on the form.
 */
export function parseUpdateCustomer(
  raw: CustomerValues,
  original: CustomerDto,
  originalKind: PartyKind = derivedKind(original.country),
): UpdateCustomerParse {
  const values = tidyCustomerValues(raw);
  const before = valuesOfCustomer(original, originalKind);

  const errors: CustomerErrors = {};
  for (const field of ['panVatNo', 'industry', 'defaultCurrency'] as const) {
    if (values[field] === '' && before[field] !== '') errors[field] = CANNOT_CLEAR;
  }

  const parsed = CustomerFieldsSchema.safeParse(customerBody(values));
  Object.assign(errors, {
    ...customerErrors(values, [], [], parsed.success ? [] : parsed.error.issues),
    ...errors,
  });
  if (Object.keys(errors).length > 0 || !parsed.success) return { ok: false, errors };

  const body = parsed.data;
  const data: Record<string, unknown> = {};
  for (const field of [
    'legalName',
    'panVatNo',
    'industry',
    'relationship',
    'defaultCurrency',
    'country',
  ] as const) {
    if (values[field] !== before[field]) data[field] = body[field];
  }
  const party: PartyEdit = {};
  if (values.website !== before.website) {
    if (values.website === '') party.website = null;
    else data.website = body.website;
  }
  if (values.line !== before.line || values.city !== before.city) {
    if (values.line === '' && values.city === '') {
      data.address = null;
    } else {
      data.address = body.address;
      data.country = body.country;
    }
  }
  if (values.kind !== originalKind) {
    // A country change makes the customer route set the derived kind; only a different kind needs the
    // unified party route, after the country change so the kind/country check passes.
    if (values.country === before.country || values.kind !== derivedKind(values.country)) {
      party.kind = values.kind as PartyKind;
    }
  }

  const hasParty = party.kind !== undefined || party.website !== undefined;
  if (Object.keys(data).length === 0 && !hasParty) return { ok: false, nothingChanged: true };
  const update = { ...data, expectedVersion: original.version } as UpdateCustomerBody;
  return hasParty ? { ok: true, data: update, party } : { ok: true, data: update };
}

// ---------------------------------------------------------------------------------------------
// Contact
// ---------------------------------------------------------------------------------------------

/** The add-contact form's text fields. Its phones and emails are posted as rows (`readPhoneRows`, `readEmailRows`). */
export interface ContactValues {
  fullName: string;
  title: string;
  /** The person's country (it may differ from the company's). */
  country: string;
  isPrimary: boolean;
  /** C31: receives invoices and payment reminders. */
  receivesBilling: boolean;
}
export type ContactField = 'fullName' | 'title' | 'country';
export type ContactErrors = FieldErrors<ContactField> & PhoneErrors & EmailErrors;

export const EMPTY_CONTACT_VALUES: ContactValues = {
  fullName: '',
  title: '',
  country: DEFAULT_COUNTRY,
  isPrimary: false,
  receivesBilling: false,
};

const CONTACT_REQUIRED: Partial<Record<ContactField, string>> = {
  fullName: "Enter the contact's full name.",
  country: "Choose the contact's country.",
};

const CONTACT_INVALID: Record<ContactField, string> = {
  fullName: "Enter the contact's full name, up to 200 characters.",
  title: 'Use up to 100 characters for the job title.',
  country: 'Choose a country from the list.',
};

export type ContactParse =
  { ok: true; data: CreatePartyContactBody } | { ok: false; errors: ContactErrors };

/** The words for a missing email when a portal invitation needs one. */
export const CONTACT_EMAIL_REQUIRED = 'Enter an email address so the invitation can be sent.';

/**
 * Checks the contact form with its phone rows (`readPhoneRows`) and email rows (`readEmailRows`)
 * against the unified `CreatePartyContactBodySchema`. `requireEmail`: the caller needs an email
 * (a new portal contact must have one to receive the invitation).
 */
export function parseContact(
  raw: ContactValues,
  phones: readonly PhoneRow[] = [],
  emails: readonly EmailRow[] = [],
  { requireEmail = false } = {},
): ContactParse {
  const values: Record<ContactField, string> = {
    fullName: clean(raw.fullName),
    title: clean(raw.title),
    country: clean(raw.country).toUpperCase(),
  };
  const parsed = CreatePartyContactBodySchema.safeParse({
    fullName: values.fullName,
    title: blankToUndefined(values.title),
    country: values.country,
    emails: emailsBody(emails),
    phones: phonesBody(phones),
    isPrimary: raw.isPrimary,
    receivesBilling: raw.receivesBilling,
  });
  if (parsed.success) {
    if (!requireEmail || emails.length > 0) return { ok: true, data: parsed.data };
    return { ok: false, errors: { emails: CONTACT_EMAIL_REQUIRED } };
  }
  const errors: ContactErrors = {};
  for (const issue of parsed.error.issues) {
    const [first] = issue.path;
    if (first === 'phones') {
      addPhoneIssue(errors, phones, issue.path.slice(1), issue);
      continue;
    }
    if (first === 'emails' || first === 'email') {
      addEmailIssue(errors, emails, issue.path.slice(1), issue);
      continue;
    }
    const field = first as ContactField | undefined;
    if (typeof field !== 'string' || !(field in CONTACT_INVALID) || errors[field]) continue;
    errors[field] =
      values[field] === '' && CONTACT_REQUIRED[field]
        ? CONTACT_REQUIRED[field]
        : CONTACT_INVALID[field];
  }
  if (requireEmail && emails.length === 0) errors.emails = CONTACT_EMAIL_REQUIRED;
  return { ok: false, errors };
}
