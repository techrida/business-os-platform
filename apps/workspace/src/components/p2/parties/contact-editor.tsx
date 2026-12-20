'use client';

import {
  DEFAULT_COUNTRY,
  isCountryCode,
  type CountryCode,
  type PartyContactDto,
  type PartyEmailInput,
  type PartyPhoneInput,
} from '@bos/contracts';
import { useActionState, useId, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { CountrySelect } from '@/components/ui/country-select';
import { EmailListInput } from '@/components/ui/email-list-input';
import { Field, Input } from '@/components/ui/field';
import { PhoneListInput } from '@/components/ui/phone-list-input';

import { createContactAction, updateContactAction } from './actions';
import type { ContactFormState } from './form-state';
import { EMPTY_CONTACT_VALUES, partyContactValues, type ContactValues } from './forms';
import styles from './parties.module.css';

const countryOf = (value: string): CountryCode => {
  const code = value.trim().toUpperCase();
  return isCountryCode(code) ? code : DEFAULT_COUNTRY;
};

/**
 * Add a shared contact to a party, or edit one. Emails and phones are the shared multi-row editors; the R-4 flags
 * say what role the person serves (billing, procurement, portal). The server action validates with the contracts.
 */
export function ContactEditor({
  partyId,
  partyCountry,
  contact,
  hasPrimary,
}: {
  partyId: string;
  partyCountry: CountryCode;
  contact?: PartyContactDto | undefined;
  hasPrimary: boolean;
}) {
  const editing = contact !== undefined;
  const [state, formAction, pending] = useActionState<ContactFormState, FormData>(
    editing ? updateContactAction : createContactAction,
    { errors: {}, savedCount: 0 },
  );
  const [values, setValues] = useState<ContactValues>(() =>
    contact === undefined
      ? { ...EMPTY_CONTACT_VALUES, country: partyCountry }
      : partyContactValues(contact),
  );
  const [emails, setEmails] = useState<PartyEmailInput[]>(() =>
    (contact?.emails ?? []).map((email) => ({
      email: email.email,
      ...(email.label !== undefined && email.label !== null ? { label: email.label } : {}),
      isPrimary: email.isPrimary,
    })),
  );
  const [phones, setPhones] = useState<PartyPhoneInput[]>(() =>
    (contact?.phones ?? []).map((phone) => ({
      country: phone.country,
      e164: phone.e164,
      ...(phone.label !== undefined && phone.label !== null ? { label: phone.label } : {}),
      isPrimary: phone.isPrimary,
    })),
  );

  // On a successful add, start the next contact afresh (the page revalidates the saved list).
  const [seenSaved, setSeenSaved] = useState(0);
  if (seenSaved !== state.savedCount) {
    setSeenSaved(state.savedCount);
    if (!editing) {
      setValues({ ...EMPTY_CONTACT_VALUES, country: partyCountry });
      setEmails([]);
      setPhones([]);
    }
  }

  const baseId = useId();
  const err = state.errors;
  const submitLabel = pending ? 'Saving' : editing ? 'Save contact' : 'Add contact';

  return (
    <form action={formAction} noValidate className={styles.formStack}>
      <input type="hidden" name="partyId" value={partyId} />
      {contact !== undefined ? (
        <>
          <input type="hidden" name="contactId" value={contact.id} />
          <input type="hidden" name="expectedVersion" value={contact.version} />
        </>
      ) : null}

      {state.error ? (
        <Alert tone="error" role="alert" title="The contact was not saved">
          {state.error}
        </Alert>
      ) : null}
      {state.saved ? (
        <Alert tone="success" role="status">
          {state.saved}
        </Alert>
      ) : null}

      <div className={styles.grid}>
        <Field label="Full name" error={err.fullName}>
          {(control) => (
            <Input
              name="fullName"
              value={values.fullName}
              maxLength={200}
              autoComplete="off"
              onChange={(event) =>
                setValues((current) => ({ ...current, fullName: event.target.value }))
              }
              {...control}
            />
          )}
        </Field>
        <Field label="Job title" optional error={err.title}>
          {(control) => (
            <Input
              name="title"
              value={values.title}
              maxLength={100}
              autoComplete="off"
              onChange={(event) =>
                setValues((current) => ({ ...current, title: event.target.value }))
              }
              {...control}
            />
          )}
        </Field>
        <Field label="Contact country" error={err.country}>
          {(control) => (
            <CountrySelect
              id={control.id}
              aria-labelledby={control['aria-labelledby']}
              aria-describedby={control['aria-describedby']}
              aria-invalid={control['aria-invalid']}
              name="country"
              required
              value={countryOf(values.country)}
              onChange={(country) => setValues((current) => ({ ...current, country }))}
            />
          )}
        </Field>
      </div>

      <Field label="Email addresses" optional error={err.emails}>
        {(control) => (
          <EmailListInput
            key={`emails-${contact?.id ?? 'new'}-${state.savedCount}`}
            name="emails"
            aria-labelledby={control['aria-labelledby']}
            aria-describedby={control['aria-describedby']}
            defaultValue={emails}
            error={err.emails}
            onChange={setEmails}
          />
        )}
      </Field>

      <Field label="Phone numbers" optional error={err.phones}>
        {(control) => (
          <PhoneListInput
            key={`phones-${contact?.id ?? 'new'}-${state.savedCount}`}
            name="phones"
            aria-labelledby={control['aria-labelledby']}
            aria-describedby={control['aria-describedby']}
            defaultValue={phones}
            defaultCountry={countryOf(values.country)}
            error={err.phones}
            onChange={setPhones}
          />
        )}
      </Field>

      <div className={styles.flags} role="group" aria-labelledby={`${baseId}-flags`}>
        <span id={`${baseId}-flags`}>Contact roles</span>
        <label className={styles.check}>
          <Checkbox
            name="receivesBilling"
            checked={values.receivesBilling}
            onCheckedChange={(next) =>
              setValues((current) => ({ ...current, receivesBilling: next }))
            }
          />
          Receives billing
        </label>
        <label className={styles.check}>
          <Checkbox
            name="receivesProcurement"
            checked={values.receivesProcurement}
            onCheckedChange={(next) =>
              setValues((current) => ({ ...current, receivesProcurement: next }))
            }
          />
          Receives procurement
        </label>
        <label className={styles.check}>
          <Checkbox
            name="portalContact"
            checked={values.portalContact}
            onCheckedChange={(next) =>
              setValues((current) => ({ ...current, portalContact: next }))
            }
          />
          Portal contact
        </label>
        <label className={styles.check}>
          <Checkbox
            name="isPrimary"
            checked={values.isPrimary}
            onCheckedChange={(next) => setValues((current) => ({ ...current, isPrimary: next }))}
          />
          Main contact
        </label>
        {hasPrimary && !values.isPrimary && editing === false ? (
          <span className={styles.contactMeta}>
            This party already has a main contact; tick Main contact to move it here.
          </span>
        ) : null}
      </div>

      <div className={styles.actions}>
        <Button type="submit" disabled={pending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
