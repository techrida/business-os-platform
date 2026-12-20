'use client';

import {
  DEFAULT_COUNTRY,
  isCountryCode,
  PARTY_KINDS,
  PARTY_ROLES,
  type CountryCode,
  type Currency,
  type PartyEmailInput,
  type PartyPhoneInput,
  type PartyRole,
} from '@bos/contracts';
import { useActionState, useState } from 'react';

import { AddressFields, type AddressValue } from '@/components/ui/address-fields';
import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { CountrySelect } from '@/components/ui/country-select';
import { EmailListInput } from '@/components/ui/email-list-input';
import { Field, Input, Select } from '@/components/ui/field';
import { PhoneListInput } from '@/components/ui/phone-list-input';
import { currencyChoices } from '@/lib/enabled-currencies';

import type { PartyFormState } from './form-state';
import type { PartyValues } from './forms';
import { derivedCurrency, derivedKind, PARTY_KIND_LABEL, ROLE_LABEL } from './model';
import styles from './parties.module.css';

const countryOf = (value: string): CountryCode => {
  const code = value.trim().toUpperCase();
  return isCountryCode(code) ? code : DEFAULT_COUNTRY;
};

/**
 * The new-party form: legal_name and the first contact's full_name are the only required fields (Q-1/Q-2). Legal form,
 * default currency and the contact's country follow the organization's country until the person changes them (Q-3,
 * Q-4). The server action decides what is saved and re-checks every field with the contracts.
 */
export function PartyNewForm({
  action,
  initial,
  enabledCurrencies,
  cancelHref,
  reloadHref,
}: {
  action: (prev: PartyFormState, form: FormData) => Promise<PartyFormState>;
  initial: PartyValues;
  enabledCurrencies: readonly Currency[];
  cancelHref: string;
  reloadHref: string;
}) {
  const [state, formAction, pending] = useActionState<PartyFormState, FormData>(action, {
    errors: {},
  });
  const [values, setValues] = useState<PartyValues>(initial);
  const [roles, setRoles] = useState<PartyRole[]>([]);
  const [emails, setEmails] = useState<PartyEmailInput[]>([]);
  const [phones, setPhones] = useState<PartyPhoneInput[]>([]);
  const [kindTouched, setKindTouched] = useState(false);
  const [currencyTouched, setCurrencyTouched] = useState(false);
  const [contactCountryChosen, setContactCountryChosen] = useState(false);

  const err = state.errors;
  const currencies = currencyChoices(enabledCurrencies, values.defaultCurrency);

  const applyCountry = (country: CountryCode) =>
    setValues((current) => {
      const changed = country !== countryOf(current.country);
      return {
        ...current,
        country,
        kind: changed && !kindTouched ? derivedKind(country) : current.kind,
        defaultCurrency:
          changed && !currencyTouched ? derivedCurrency(country) : current.defaultCurrency,
        contactCountry: changed && !contactCountryChosen ? country : current.contactCountry,
      };
    });

  const setAddress = (address: AddressValue) => {
    setValues((current) => ({
      ...current,
      line: address.line,
      city: address.city,
    }));
    applyCountry(address.country);
  };

  const toggleRole = (role: PartyRole, next: boolean) =>
    setRoles((current) =>
      next
        ? [...current.filter((item) => item !== role), role]
        : current.filter((item) => item !== role),
    );

  return (
    <form action={formAction} noValidate className={styles.formStack}>
      {state.error ? (
        <Alert
          tone="error"
          role="alert"
          title="The party was not created"
          actions={state.reload ? <a href={reloadHref}>Reload this page</a> : null}
        >
          {state.error}
        </Alert>
      ) : null}

      <section className={styles.formStack} aria-label="Organization">
        <h2>Organization</h2>
        <div className={styles.grid}>
          <Field label="Legal name" error={err.legalName}>
            {(control) => (
              <Input
                name="legalName"
                value={values.legalName}
                maxLength={200}
                autoComplete="organization"
                onChange={(event) =>
                  setValues((current) => ({ ...current, legalName: event.target.value }))
                }
                {...control}
              />
            )}
          </Field>
          <Field label="Website" optional error={err.website}>
            {(control) => (
              <Input
                name="website"
                type="url"
                value={values.website}
                maxLength={500}
                placeholder="https://example.com"
                autoComplete="url"
                onChange={(event) =>
                  setValues((current) => ({ ...current, website: event.target.value }))
                }
                {...control}
              />
            )}
          </Field>
          <Field label="PAN/VAT" optional error={err.panVatNo}>
            {(control) => (
              <Input
                name="panVatNo"
                value={values.panVatNo}
                maxLength={20}
                autoComplete="off"
                onChange={(event) =>
                  setValues((current) => ({ ...current, panVatNo: event.target.value }))
                }
                {...control}
              />
            )}
          </Field>
          <Field label="Industry" optional error={err.industry}>
            {(control) => (
              <Input
                name="industry"
                value={values.industry}
                maxLength={100}
                autoComplete="off"
                onChange={(event) =>
                  setValues((current) => ({ ...current, industry: event.target.value }))
                }
                {...control}
              />
            )}
          </Field>
          <Field
            label="Legal form"
            hint="Filled from the country; change it if needed."
            error={err.kind}
          >
            {(control) => (
              <Select
                name="kind"
                value={values.kind}
                onChange={(event) => {
                  setKindTouched(true);
                  setValues((current) => ({ ...current, kind: event.target.value }));
                }}
                {...control}
                options={PARTY_KINDS.map((kind) => ({
                  value: kind,
                  label: PARTY_KIND_LABEL[kind],
                }))}
              />
            )}
          </Field>
          <Field
            label="Default currency"
            hint="Filled from the country; change it if needed."
            error={err.defaultCurrency}
          >
            {(control) => (
              <Select
                name="defaultCurrency"
                value={values.defaultCurrency}
                onChange={(event) => {
                  setCurrencyTouched(true);
                  setValues((current) => ({ ...current, defaultCurrency: event.target.value }));
                }}
                {...control}
                options={currencies.map((choice) => ({
                  value: choice.value,
                  label: choice.label,
                }))}
              />
            )}
          </Field>
        </div>

        <div>
          <AddressFields
            name="address"
            value={{
              line: values.line,
              city: values.city,
              country: countryOf(values.country),
            }}
            onChange={setAddress}
            errors={{ line: err.line, city: err.city, country: err.country }}
          />
          <label className={styles.check}>
            <Checkbox
              name="vatRegistered"
              checked={values.vatRegistered}
              onCheckedChange={(next) =>
                setValues((current) => ({ ...current, vatRegistered: next }))
              }
            />
            VAT registered
          </label>
        </div>
      </section>

      <section className={styles.formStack} aria-label="Roles">
        <h2>Roles</h2>
        <div
          className={styles.roles}
          role="group"
          aria-label="Roles"
          aria-describedby={err.roles ? 'party-roles-error' : undefined}
        >
          {PARTY_ROLES.map((role) => (
            <label key={role} className={styles.check}>
              <Checkbox
                name="roles"
                value={role}
                checked={roles.includes(role)}
                onCheckedChange={(next) => toggleRole(role, next)}
              />
              {ROLE_LABEL[role]}
            </label>
          ))}
        </div>
        {err.roles ? (
          <p id="party-roles-error" role="alert" className={styles.errorText}>
            {err.roles}
          </p>
        ) : null}
      </section>

      <section className={styles.formStack} aria-label="First contact">
        <h2>First contact</h2>
        <div className={styles.grid}>
          <Field label="Full name" error={err.contactName}>
            {(control) => (
              <Input
                name="contactName"
                value={values.contactName}
                maxLength={200}
                autoComplete="name"
                onChange={(event) =>
                  setValues((current) => ({ ...current, contactName: event.target.value }))
                }
                {...control}
              />
            )}
          </Field>
          <Field label="Job title" optional error={err.contactTitle}>
            {(control) => (
              <Input
                name="contactTitle"
                value={values.contactTitle}
                maxLength={100}
                autoComplete="organization-title"
                onChange={(event) =>
                  setValues((current) => ({ ...current, contactTitle: event.target.value }))
                }
                {...control}
              />
            )}
          </Field>
          <Field label="Contact country" error={err.contactCountry}>
            {(control) => (
              <CountrySelect
                id={control.id}
                aria-labelledby={control['aria-labelledby']}
                aria-describedby={control['aria-describedby']}
                aria-invalid={control['aria-invalid']}
                name="contactCountry"
                required
                value={countryOf(values.contactCountry)}
                onChange={(country) => {
                  setContactCountryChosen(true);
                  setValues((current) => ({ ...current, contactCountry: country }));
                }}
              />
            )}
          </Field>
        </div>

        <Field label="Email addresses" optional>
          {(control) => (
            <EmailListInput
              name="contactEmails"
              aria-labelledby={control['aria-labelledby']}
              aria-describedby={control['aria-describedby']}
              defaultValue={emails}
              error={err.emails}
              onChange={setEmails}
            />
          )}
        </Field>

        <Field label="Phone numbers" optional>
          {(control) => (
            <PhoneListInput
              name="contactPhones"
              aria-labelledby={control['aria-labelledby']}
              aria-describedby={control['aria-describedby']}
              defaultValue={phones}
              defaultCountry={countryOf(values.contactCountry)}
              error={err.phones}
              onChange={setPhones}
            />
          )}
        </Field>

        <div className={styles.flags} role="group" aria-label="Contact roles">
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
        </div>
      </section>

      <div className={styles.actions}>
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Create party'}
        </Button>
        <LinkButton href={cancelHref} variant="secondary">
          Cancel
        </LinkButton>
      </div>
    </form>
  );
}
