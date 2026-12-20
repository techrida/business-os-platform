'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { PartyRoleSchema, type PartyRole } from '@bos/contracts';

import {
  attachPartyRole,
  createParty,
  createPartyContact,
  updatePartyContact,
} from '@/lib/api-parties';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import type { ContactFormState, PartyFormState, RoleFormState } from './form-state';
import {
  EMPTY_CONTACT_VALUES,
  parseCreateContact,
  parseCreateParty,
  parseUpdateContact,
  readEmailRows,
  readPhoneRows,
  tidyPartyValues,
  type ContactValues,
  type PartyTextFields,
  type PartyValues,
} from './forms';
import { isGuid, ROLE_LABEL, ROLE_WRITE_PERMISSION } from './model';

const NO_WRITE =
  'Your roles do not include changing this party. Ask an administrator if you need to.';
const INCOMPLETE = 'This form is incomplete. Reload the page and try again.';

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

function checked(form: FormData, name: string): boolean {
  const value = form.get(name);
  return value === 'true' || value === 'on';
}

const POSTED_AS: Partial<Record<PartyTextFields, string>> = {
  line: 'address.line',
  city: 'address.city',
  country: 'address.country',
};

function partyValues(form: FormData): PartyValues {
  const raw: Partial<PartyValues> = {
    vatRegistered: checked(form, 'vatRegistered'),
    receivesBilling: checked(form, 'receivesBilling'),
    receivesProcurement: checked(form, 'receivesProcurement'),
    portalContact: checked(form, 'portalContact'),
  };
  const fields: readonly PartyTextFields[] = [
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
  for (const field of fields) raw[field] = text(form, POSTED_AS[field] ?? field);
  return tidyPartyValues(raw);
}

function contactValues(form: FormData): ContactValues {
  return {
    fullName: text(form, 'fullName'),
    title: text(form, 'title'),
    country: text(form, 'country') || EMPTY_CONTACT_VALUES.country,
    isPrimary: checked(form, 'isPrimary'),
    receivesBilling: checked(form, 'receivesBilling'),
    receivesProcurement: checked(form, 'receivesProcurement'),
    portalContact: checked(form, 'portalContact'),
  };
}

/** `POST /v1/parties` from the new-party form: legal_name and the first contact's full_name are required. */
export async function createPartyAction(
  _prev: PartyFormState,
  form: FormData,
): Promise<PartyFormState> {
  const session = await requireStaffSession('/parties/new');
  const roles = form.getAll('roles').filter((value): value is string => typeof value === 'string');
  const parsedRoles = roles.flatMap((value) => {
    const result = PartyRoleSchema.safeParse(value);
    return result.success ? [result.data] : [];
  });
  if (parsedRoles.length === 0) {
    return { errors: { roles: 'Choose at least one role.' } };
  }

  const grants = await getGrants(session);
  const mayCreate = parsedRoles.some((role: PartyRole) =>
    hasGrant(grants, ROLE_WRITE_PERMISSION[role]),
  );
  if (!mayCreate) return { errors: {}, error: NO_WRITE };

  const parsed = parseCreateParty({
    values: partyValues(form),
    roles: parsedRoles,
    emails: readEmailRows(form, 'contactEmails'),
    phones: readPhoneRows(form, 'contactPhones'),
  });
  if (!parsed.ok) return { errors: parsed.errors };

  let id: string;
  try {
    id = (await createParty(session, parsed.data)).id;
  } catch (err) {
    const failure = failureOf(err);
    return {
      errors: {},
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath('/parties');
  redirect(`/parties/${encodeURIComponent(id)}?created=1`);
}

/** `POST /v1/parties/:id/roles`: attach a role the caller may create (R-3). */
export async function attachRoleAction(
  _prev: RoleFormState,
  form: FormData,
): Promise<RoleFormState> {
  const partyId = text(form, 'partyId');
  if (!isGuid(partyId)) return { error: INCOMPLETE };
  const parsedRole = PartyRoleSchema.safeParse(text(form, 'role'));
  if (!parsedRole.success) return { error: 'Choose a role to attach.' };
  const session = await requireStaffSession(`/parties/${partyId}`);
  if (!hasGrant(await getGrants(session), ROLE_WRITE_PERMISSION[parsedRole.data])) {
    return { error: NO_WRITE };
  }
  try {
    await attachPartyRole(session, partyId, parsedRole.data);
  } catch (err) {
    return { error: failureOf(err).message };
  }
  revalidatePath('/parties');
  revalidatePath(`/parties/${partyId}`);
  return { saved: `${ROLE_LABEL[parsedRole.data]} role attached.` };
}

/** `POST /v1/parties/:id/contacts`: add a shared contact with its emails, phones and role flags. */
export async function createContactAction(
  prev: ContactFormState,
  form: FormData,
): Promise<ContactFormState> {
  const partyId = text(form, 'partyId');
  if (!isGuid(partyId)) return { ...prev, error: INCOMPLETE };
  const session = await requireStaffSession(`/parties/${partyId}`);
  const parsed = parseCreateContact(
    contactValues(form),
    readEmailRows(form, 'emails'),
    readPhoneRows(form, 'phones'),
  );
  if (!parsed.ok) return { ...prev, errors: parsed.errors };
  try {
    await createPartyContact(session, partyId, parsed.data);
  } catch (err) {
    const failure = failureOf(err);
    return {
      ...prev,
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath('/parties');
  revalidatePath(`/parties/${partyId}`);
  return {
    errors: {},
    saved: 'Contact added.',
    savedCount: prev.savedCount + 1,
  };
}

/** `PATCH /v1/parties/:id/contacts/:contactId`: replace a contact's details, emails, phones and flags. */
export async function updateContactAction(
  prev: ContactFormState,
  form: FormData,
): Promise<ContactFormState> {
  const partyId = text(form, 'partyId');
  const contactId = text(form, 'contactId');
  const expectedVersion = Number(text(form, 'expectedVersion'));
  if (!isGuid(partyId) || !isGuid(contactId)) return { ...prev, error: INCOMPLETE };
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return { ...prev, error: INCOMPLETE, reload: true };
  }
  const session = await requireStaffSession(`/parties/${partyId}`);
  const parsed = parseUpdateContact(
    contactValues(form),
    readEmailRows(form, 'emails'),
    readPhoneRows(form, 'phones'),
    expectedVersion,
  );
  if (!parsed.ok) return { ...prev, errors: parsed.errors };
  try {
    await updatePartyContact(session, partyId, contactId, parsed.data);
  } catch (err) {
    const failure = failureOf(err);
    return {
      ...prev,
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath('/parties');
  revalidatePath(`/parties/${partyId}`);
  return {
    errors: {},
    saved: 'Contact saved.',
    savedCount: prev.savedCount + 1,
  };
}
