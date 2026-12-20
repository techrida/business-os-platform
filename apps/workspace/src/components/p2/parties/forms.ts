import {
  CreatePartyBodySchema,
  CreatePartyContactBodySchema,
  DEFAULT_COUNTRY,
  EMAIL_LABELS,
  PARTY_ROLES,
  PHONE_LABELS,
  UpdatePartyContactBodySchema,
  type CreatePartyBody,
  type CreatePartyContactBody,
  type EmailLabel,
  type PartyContactDto,
  type PartyRole,
  type PhoneLabel,
  type UpdatePartyContactBody,
} from '@bos/contracts';

import { postedEmailRowIndexes, rawEmailRows } from '@/components/ui/email-rows';
import { postedPhoneRowIndexes, rawPhoneRows } from '@/components/ui/phone-rows';

import { derivedCurrency, derivedKind } from './model';

export type FieldErrors<K extends string> = Partial<Record<K, string>>;

export interface EmailRow {
  email: string;
  label?: EmailLabel;
  isPrimary: boolean;
  /** The row's position in the form, for putting a refusal back on the right row. */
  index: number;
}

export interface PhoneRow {
  country: string;
  e164: string;
  label?: string;
  isPrimary: boolean;
  index: number;
}

/** A phone with the punctuation people type removed: spaces, hyphens, dots and brackets. */
export function normalizePhone(raw: string): string {
  return raw.replace(/[\s().-]+/g, '');
}

/** The emails `EmailListInput name={name}` posted, in row order, normalised to lower case. */
export function readEmailRows(form: FormData, name: string): EmailRow[] {
  const rows: EmailRow[] = [];
  for (const posted of rawEmailRows(form, name, { rows: postedEmailRowIndexes(form, name) })) {
    if (posted.email === '') continue;
    const label = (EMAIL_LABELS as readonly string[]).includes(posted.label)
      ? (posted.label as EmailLabel)
      : undefined;
    rows.push({
      email: posted.email.toLowerCase(),
      ...(label !== undefined ? { label } : {}),
      isPrimary: posted.isPrimary,
      index: posted.row,
    });
  }
  const first = rows[0];
  if (first !== undefined && !rows.some((row) => row.isPrimary)) first.isPrimary = true;
  return rows;
}

/** The phones `PhoneListInput name={name}` posted, in row order. */
export function readPhoneRows(form: FormData, name: string): PhoneRow[] {
  const rows: PhoneRow[] = [];
  for (const posted of rawPhoneRows(form, name, { rows: postedPhoneRowIndexes(form, name) })) {
    const e164 = normalizePhone(posted.number);
    if (e164 === '') continue;
    const label = (PHONE_LABELS as readonly string[]).includes(posted.label)
      ? (posted.label as PhoneLabel)
      : undefined;
    rows.push({
      country: posted.country.toUpperCase(),
      e164,
      ...(label !== undefined ? { label } : {}),
      isPrimary: posted.isPrimary,
      index: posted.row,
    });
  }
  const first = rows[0];
  if (first !== undefined && !rows.some((row) => row.isPrimary)) first.isPrimary = true;
  return rows;
}

function emailsBody(rows: readonly EmailRow[]): Record<string, unknown>[] {
  return rows.map((row) => ({
    email: row.email,
    ...(row.label !== undefined ? { label: row.label } : {}),
    isPrimary: row.isPrimary,
  }));
}

function phonesBody(rows: readonly PhoneRow[]): Record<string, unknown>[] {
  return rows.map((row) => ({
    country: row.country,
    e164: row.e164,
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

const clean = (value: string): string => value.trim();
const blankToUndefined = (value: string): string | undefined => (value === '' ? undefined : value);

// ---------------------------------------------------------------------------------------------
// New party
// ---------------------------------------------------------------------------------------------

export interface PartyValues {
  legalName: string;
  website: string;
  panVatNo: string;
  industry: string;
  kind: string;
  vatRegistered: boolean;
  line: string;
  city: string;
  country: string;
  defaultCurrency: string;
  contactName: string;
  contactTitle: string;
  contactCountry: string;
  receivesBilling: boolean;
  receivesProcurement: boolean;
  portalContact: boolean;
}

export type PartyTextFields =
  | 'legalName'
  | 'website'
  | 'panVatNo'
  | 'industry'
  | 'kind'
  | 'line'
  | 'city'
  | 'country'
  | 'defaultCurrency'
  | 'contactName'
  | 'contactTitle'
  | 'contactCountry';

export type PartyErrorField = PartyTextFields | 'roles' | 'emails' | 'phones';

export type PartyErrors = FieldErrors<PartyErrorField>;

export const EMPTY_PARTY_VALUES: PartyValues = {
  legalName: '',
  website: '',
  panVatNo: '',
  industry: '',
  kind: derivedKind(DEFAULT_COUNTRY),
  vatRegistered: false,
  line: '',
  city: '',
  country: DEFAULT_COUNTRY,
  defaultCurrency: derivedCurrency(DEFAULT_COUNTRY),
  contactName: '',
  contactTitle: '',
  contactCountry: DEFAULT_COUNTRY,
  receivesBilling: false,
  receivesProcurement: false,
  portalContact: false,
};

export const PARTY_TEXT_FIELDS: readonly PartyTextFields[] = [
  'legalName',
  'website',
  'panVatNo',
  'industry',
  'kind',
  'line',
  'city',
  'country',
  'defaultCurrency',
  'contactName',
  'contactTitle',
  'contactCountry',
];

export function tidyPartyValues(raw: Partial<PartyValues>): PartyValues {
  const out = { ...EMPTY_PARTY_VALUES };
  for (const field of PARTY_TEXT_FIELDS) out[field] = clean(raw[field] ?? '');
  out.country = out.country.toUpperCase();
  out.contactCountry = out.contactCountry.toUpperCase();
  out.vatRegistered = raw.vatRegistered === true;
  out.receivesBilling = raw.receivesBilling === true;
  out.receivesProcurement = raw.receivesProcurement === true;
  out.portalContact = raw.portalContact === true;
  return out;
}

function partyErrorField(path: readonly PropertyKey[]): PartyErrorField | undefined {
  const [first, second, third] = path;
  if (first === 'contact') {
    switch (second) {
      case 'fullName':
        return 'contactName';
      case 'title':
        return 'contactTitle';
      case 'country':
        return 'contactCountry';
      case 'emails':
      case 'email':
        return 'emails';
      case 'phones':
        return 'phones';
      default:
        return 'contactName';
    }
  }
  if (first === 'addressLine') return 'line';
  if (first === 'addressCity') return 'city';
  if (first === 'roles') return 'roles';
  if (typeof first === 'string' && (PARTY_TEXT_FIELDS as readonly string[]).includes(first)) {
    return first as PartyTextFields;
  }
  // A contact email/phone issue arrives as `contact.emails[i].email`; nothing else is expected here.
  void third;
  return undefined;
}

export type CreatePartyParse =
  { ok: true; data: CreatePartyBody } | { ok: false; errors: PartyErrors };

/** Checks the new-party form against `CreatePartyBodySchema` and words each refusal for a person. */
export function parseCreateParty(input: {
  values: PartyValues;
  roles: readonly string[];
  emails: readonly EmailRow[];
  phones: readonly PhoneRow[];
}): CreatePartyParse {
  const v = tidyPartyValues(input.values);
  const roles = PARTY_ROLES.filter((role: PartyRole) => input.roles.includes(role));
  const address =
    v.line === '' && v.city === ''
      ? {}
      : { addressLine: v.line === '' ? null : v.line, addressCity: v.city === '' ? null : v.city };
  const parsed = CreatePartyBodySchema.safeParse({
    legalName: v.legalName,
    ...(blankToUndefined(v.website) !== undefined ? { website: v.website } : {}),
    ...(blankToUndefined(v.panVatNo) !== undefined ? { panVatNo: v.panVatNo } : {}),
    ...(blankToUndefined(v.industry) !== undefined ? { industry: v.industry } : {}),
    ...(blankToUndefined(v.kind) !== undefined ? { kind: v.kind } : {}),
    vatRegistered: v.vatRegistered,
    ...address,
    country: v.country,
    ...(blankToUndefined(v.defaultCurrency) !== undefined
      ? { defaultCurrency: v.defaultCurrency }
      : {}),
    roles,
    contact: {
      fullName: v.contactName,
      ...(blankToUndefined(v.contactTitle) !== undefined ? { title: v.contactTitle } : {}),
      country: v.contactCountry,
      emails: emailsBody(input.emails),
      phones: phonesBody(input.phones),
      receivesBilling: v.receivesBilling,
      receivesProcurement: v.receivesProcurement,
      portalContact: v.portalContact,
    },
  });
  if (parsed.success) return { ok: true, data: parsed.data };

  const errors: PartyErrors = {};
  for (const issue of parsed.error.issues) {
    const field = partyErrorField(issue.path);
    if (field === undefined || errors[field]) continue;
    if (field === 'legalName' && v.legalName === '') {
      errors[field] = "Enter the organization's legal name.";
    } else if (field === 'contactName' && v.contactName === '') {
      errors[field] = "Enter the contact's full name.";
    } else if (field === 'roles') {
      errors[field] = 'Choose at least one role.';
    } else if (field === 'website') {
      errors[field] = 'Enter a website like https://example.com.';
    } else if (field === 'panVatNo') {
      errors[field] =
        v.country === 'NP'
          ? 'A Nepal PAN is 9 digits, for example 301234567.'
          : 'Use 5 to 20 letters, digits or hyphens, for example 301234567.';
    } else if (field === 'emails') {
      errors[field] = sentence(issue.message);
    } else if (field === 'phones') {
      errors[field] = sentence(issue.message);
    } else {
      errors[field] = sentence(issue.message);
    }
  }
  return { ok: false, errors };
}

// ---------------------------------------------------------------------------------------------
// Contact
// ---------------------------------------------------------------------------------------------

export interface ContactValues {
  fullName: string;
  title: string;
  country: string;
  isPrimary: boolean;
  receivesBilling: boolean;
  receivesProcurement: boolean;
  portalContact: boolean;
}

export type ContactErrorField = 'fullName' | 'title' | 'country' | 'emails' | 'phones';
export type ContactErrors = FieldErrors<ContactErrorField>;

export const EMPTY_CONTACT_VALUES: ContactValues = {
  fullName: '',
  title: '',
  country: DEFAULT_COUNTRY,
  isPrimary: false,
  receivesBilling: false,
  receivesProcurement: false,
  portalContact: false,
};

export function partyContactValues(contact: PartyContactDto): ContactValues {
  return {
    fullName: contact.fullName,
    title: contact.title ?? '',
    country: contact.country,
    isPrimary: contact.isPrimary,
    receivesBilling: contact.receivesBilling,
    receivesProcurement: contact.receivesProcurement,
    portalContact: contact.portalContact,
  };
}

function contactErrors(
  values: { fullName: string; country: string },
  issues: readonly { path: PropertyKey[]; message: string }[],
): ContactErrors {
  const errors: ContactErrors = {};
  for (const issue of issues) {
    const [first, second] = issue.path;
    let field: ContactErrorField | undefined;
    if (first === 'emails' || first === 'email') field = 'emails';
    else if (first === 'phones') field = 'phones';
    else if (first === 'fullName' || first === 'title' || first === 'country') field = first;
    else if (first === 'contact') {
      if (second === 'fullName') field = 'fullName';
      else if (second === 'title') field = 'title';
      else if (second === 'country') field = 'country';
      else if (second === 'emails' || second === 'email') field = 'emails';
      else if (second === 'phones') field = 'phones';
    }
    if (field === undefined || errors[field]) continue;
    if (field === 'fullName' && values.fullName === '') {
      errors[field] = "Enter the contact's full name.";
    } else if (field === 'country' && values.country === '') {
      errors[field] = "Choose the contact's country.";
    } else {
      errors[field] = sentence(issue.message);
    }
  }
  return errors;
}

function contactBody(
  values: ContactValues,
  emails: readonly EmailRow[],
  phones: readonly PhoneRow[],
): Record<string, unknown> {
  return {
    fullName: clean(values.fullName),
    ...(clean(values.title) !== '' ? { title: clean(values.title) } : {}),
    country: clean(values.country).toUpperCase(),
    emails: emailsBody(emails),
    phones: phonesBody(phones),
    isPrimary: values.isPrimary,
    receivesBilling: values.receivesBilling,
    receivesProcurement: values.receivesProcurement,
    portalContact: values.portalContact,
  };
}

export type CreateContactParse =
  { ok: true; data: CreatePartyContactBody } | { ok: false; errors: ContactErrors };

export function parseCreateContact(
  values: ContactValues,
  emails: readonly EmailRow[],
  phones: readonly PhoneRow[],
): CreateContactParse {
  const parsed = CreatePartyContactBodySchema.safeParse(contactBody(values, emails, phones));
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    errors: contactErrors(
      { fullName: clean(values.fullName), country: clean(values.country) },
      parsed.error.issues,
    ),
  };
}

export type UpdateContactParse =
  { ok: true; data: UpdatePartyContactBody } | { ok: false; errors: ContactErrors };

export function parseUpdateContact(
  values: ContactValues,
  emails: readonly EmailRow[],
  phones: readonly PhoneRow[],
  expectedVersion: number,
): UpdateContactParse {
  const parsed = UpdatePartyContactBodySchema.safeParse({
    ...contactBody(values, emails, phones),
    expectedVersion,
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    errors: contactErrors(
      { fullName: clean(values.fullName), country: clean(values.country) },
      parsed.error.issues,
    ),
  };
}
