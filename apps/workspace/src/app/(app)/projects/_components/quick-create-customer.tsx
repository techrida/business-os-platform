'use client';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  CreateCustomerBodySchema,
  CustomerDtoSchema,
  DEFAULT_COUNTRY,
  type CustomerDto,
  type PartyEmailInput,
} from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { CountrySelect } from '@/components/ui/country-select';
import { Dialog } from '@/components/ui/dialog';
import { EmailListInput } from '@/components/ui/email-list-input';
import { Field, Input } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';
import styles from './projects.module.css';

const messages: Record<string, string> = {
  legalName: 'Enter a customer name',
  website: 'Enter a website address like example.com or https://example.com',
  country: 'Choose a country',
  'address.line': 'Enter both the street address and the city, or neither',
  'address.city': 'Enter both the street address and the city, or neither',
  'contact.fullName': 'Enter a contact name',
  'contact.emails': 'Enter a valid email address',
  'contact.country': 'Choose the contact country',
};

export function QuickCreateCustomer({
  name,
  onClose,
  onCloseAutoFocus,
  onCreated,
}: {
  name: string;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onCreated: (customer: CustomerDto) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [country, setCountry] = useState(DEFAULT_COUNTRY);
  const [contactCountry, setContactCountry] = useState(DEFAULT_COUNTRY);
  const [contactCountryChosen, setContactCountryChosen] = useState(false);
  const [emails, setEmails] = useState<PartyEmailInput[]>([]);
  const key = useRef(crypto.randomUUID());
  const clear = (field: string) => setErrors((previous) => ({ ...previous, [field]: '' }));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onCloseAutoFocus={onCloseAutoFocus}
      locked={busy}
      size="small"
      title="Add Customer"
      description="Create a customer and their first contact, then return to your project."
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="quick-create-customer" disabled={busy}>
            Add Customer
          </Button>
        </>
      }
    >
      <form
        id="quick-create-customer"
        className={styles.stack}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const fields = new FormData(form);
          const text = (name: string) => {
            const value = fields.get(name);
            return typeof value === 'string' ? value.trim() : '';
          };
          const line = text('address.line');
          const city = text('address.city');
          const website = text('website');
          const parsed = CreateCustomerBodySchema.safeParse({
            legalName: fields.get('legalName'),
            ...(website !== '' ? { website } : {}),
            country,
            ...(line !== '' && city !== '' ? { address: { line, city } } : {}),
            contact: {
              fullName: fields.get('contact.fullName'),
              emails,
              country: contactCountry,
            },
          });
          const next: Record<string, string> = {};
          if (line !== '' && city === '') next['address.city'] = messages['address.city']!;
          if (line === '' && city !== '') next['address.line'] = messages['address.line']!;
          if (!parsed.success) {
            for (const issue of parsed.error.issues) {
              const path = issue.path.map(String);
              const field =
                path[0] === 'contact' && path[1] === 'emails' ? 'contact.emails' : path.join('.');
              next[field] ??= messages[field] ?? 'Check this field';
            }
          }
          if (Object.keys(next).length > 0 || !parsed.success) {
            flushSync(() => setErrors(next));
            form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
            return;
          }
          void (async () => {
            setBusy(true);
            setError('');
            try {
              const response = await fetch('/api/customers', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'Idempotency-Key': key.current },
                body: JSON.stringify(parsed.data),
              });
              const data: unknown = await response.json();
              if (!response.ok) {
                if (response.status < 500) key.current = crypto.randomUUID();
                const message = (data as { error?: { message?: unknown } })?.error?.message;
                throw new Error(
                  typeof message === 'string' ? message : 'Could not create customer.',
                );
              }
              const created = CustomerDtoSchema.safeParse(data);
              if (!created.success) throw new Error('Could not read the new customer.');
              toast.success('Customer created');
              onCreated(created.data);
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Could not create customer.');
            } finally {
              setBusy(false);
            }
          })();
        }}
      >
        {error && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
        <Field label="Customer name" error={errors.legalName}>
          {(p) => (
            <Input
              {...p}
              name="legalName"
              defaultValue={name}
              required
              maxLength={200}
              onChange={() => clear('legalName')}
            />
          )}
        </Field>
        <Field label="Website" optional error={errors.website}>
          {(p) => (
            <Input
              {...p}
              name="website"
              type="text"
              inputMode="url"
              maxLength={300}
              placeholder="https://example.com"
              onChange={() => clear('website')}
            />
          )}
        </Field>
        <Field label="Address" optional error={errors['address.line']}>
          {(p) => (
            <Input
              {...p}
              name="address.line"
              maxLength={500}
              onChange={() => clear('address.line')}
            />
          )}
        </Field>
        <Field label="City" optional error={errors['address.city']}>
          {(p) => (
            <Input
              {...p}
              name="address.city"
              maxLength={100}
              onChange={() => clear('address.city')}
            />
          )}
        </Field>
        <Field label="Country" error={errors.country}>
          {(p) => (
            <CountrySelect
              {...p}
              value={country}
              onChange={(next) => {
                setCountry(next);
                if (!contactCountryChosen) setContactCountry(next);
                clear('country');
              }}
            />
          )}
        </Field>
        <Field label="Contact name" error={errors['contact.fullName']}>
          {(p) => (
            <Input
              {...p}
              name="contact.fullName"
              required
              maxLength={200}
              onChange={() => clear('contact.fullName')}
            />
          )}
        </Field>
        <Field label="Contact email" optional error={errors['contact.emails']}>
          {(p) => (
            <EmailListInput
              name="contactEmails"
              aria-labelledby={p['aria-labelledby']}
              aria-describedby={p['aria-describedby']}
              defaultValue={emails}
              onChange={(next) => {
                setEmails(next);
                clear('contact.emails');
              }}
              error={errors['contact.emails']}
            />
          )}
        </Field>
        <Field label="Contact country" error={errors['contact.country']}>
          {(p) => (
            <CountrySelect
              {...p}
              value={contactCountry}
              onChange={(next) => {
                setContactCountry(next);
                setContactCountryChosen(true);
                clear('contact.country');
              }}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
