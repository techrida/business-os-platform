'use client';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  CreateCustomerBodySchema,
  CustomerDtoSchema,
  DEFAULT_COUNTRY,
  type CustomerDto,
} from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { CountrySelect } from '@/components/ui/country-select';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';
import styles from './projects.module.css';

const messages: Record<string, string> = {
  legalName: 'Enter a customer name',
  website: 'Enter a website address like example.com or https://example.com',
  country: 'Choose a country',
  'address.line': 'Enter a street address',
  'address.city': 'Enter a city',
  'contact.fullName': 'Enter a contact name',
  'contact.email': 'Enter a valid email address',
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
          const website = text('website');
          const addressLine = text('address.line');
          const addressCity = text('address.city');
          const email = text('contact.email');
          const parsed = CreateCustomerBodySchema.safeParse({
            legalName: fields.get('legalName'),
            ...(website !== '' ? { website } : {}),
            country,
            ...(addressLine !== '' || addressCity !== ''
              ? { address: { line: addressLine, city: addressCity } }
              : {}),
            contact: {
              fullName: fields.get('contact.fullName'),
              ...(email !== '' ? { email } : {}),
              country: contactCountry,
            },
          });
          if (!parsed.success) {
            const next = Object.fromEntries(
              parsed.error.issues.map((issue) => {
                const field = issue.path.join('.');
                return [field, messages[field] ?? 'Check this field'];
              }),
            );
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
              inputMode="url"
              maxLength={300}
              placeholder="example.com"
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
        <Field label="Contact email" optional error={errors['contact.email']}>
          {(p) => (
            <Input
              {...p}
              name="contact.email"
              type="email"
              onChange={() => clear('contact.email')}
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
