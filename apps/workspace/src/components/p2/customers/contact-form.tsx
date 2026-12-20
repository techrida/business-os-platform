'use client';

import type {
  CountryCode,
  PartyContactDto,
  PartyEmailInput,
  PartyPhoneInput,
} from '@bos/contracts';
import { DEFAULT_COUNTRY } from '@bos/contracts/constants';
import { useActionState, useEffect, useId, useRef, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { CountrySelect } from '@/components/ui/country-select';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { EmailListInput } from '@/components/ui/email-list-input';
import { Field, Input } from '@/components/ui/field';
import { PhoneListInput } from '@/components/ui/phone-list-input';
import { toast } from '@/components/ui/toast';

import type { ContactFormState } from './form-state';
import { EMPTY_CONTACT_VALUES, type ContactField, type ContactValues } from './forms';
import styles from './customer-form.module.css';
export const PRIMARY_TAKEN_REASON = 'This customer already has a main contact.';
/** Why the main contact's own box is locked when it is edited (C31: the main mark moves only to another contact). */
export const KEEP_PRIMARY_REASON = 'Choose another primary contact first.';

/**
 * Add a contact to a customer, or edit one (`contact`, C31). Drafts belong to the current save count, so a
 * successful save resets the fields (empty to add, the saved contact to edit) while a refusal keeps what was typed.
 * A save and a lost race for the main contact are transient, so they are toasts; a refusal that
 * blocks the save stays on the form.
 */
export function ContactForm({
  action,
  customerId,
  idempotencyKey,
  hasPrimary,
  requireEmail = false,
  customerCountry = DEFAULT_COUNTRY,
  inDialog = false,
  initialName = '',
  open: openProp,
  onOpenChange,
  hidePrimary = false,
  onSaved,
  contact,
}: {
  action: (prev: ContactFormState, form: FormData) => Promise<ContactFormState>;
  customerId: string;
  /** A UUID the server made for this render. */
  idempotencyKey: string;
  /** The customer already has a main contact, so this one cannot be made the main one. */
  hasPrimary: boolean;
  /** The contact needs an email: a new portal contact must have one to receive the invitation. */
  requireEmail?: boolean;
  /** The customer's country, which a new contact starts in. */
  customerCountry?: CountryCode;
  inDialog?: boolean;
  /** The full name the form starts with (a picker's `Create "<typed>"`). */
  initialName?: string;
  /**
   * Controlled dialog (a picker opens it, so it has no trigger button of its own). Only with `inDialog`; the
   * caller closes it on `onOpenChange(false)` and on `onSaved`.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Leave out the main-contact tick: a picker does not know whether the customer has a main contact. */
  hidePrimary?: boolean;
  /** Called once when a contact is saved, with its id. */
  onSaved?: (contactId: string | undefined) => void;
  /**
   * C31: edit this contact instead of adding one. The form starts with its values, posts its id and version, and
   * has no trigger button (the caller opens it with `open` / `onOpenChange`). `hasPrimary` then means another
   * contact is the main one, and ticking the box moves the main mark here.
   */
  contact?: PartyContactDto;
}) {
  const [state, formAction, pending] = useActionState<ContactFormState, FormData>(action, {
    key: idempotencyKey,
    errors: {},
    savedCount: 0,
  });
  const formId = useId();
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const empty: ContactValues =
    contact === undefined
      ? { ...EMPTY_CONTACT_VALUES, country: customerCountry, fullName: initialName }
      : {
          fullName: contact.fullName,
          title: contact.title ?? '',
          country: contact.country,
          isPrimary: contact.isPrimary,
          receivesBilling: contact.receivesBilling,
        };
  const startPhones: PartyPhoneInput[] = contact?.phones ?? [];
  const listed = contact?.emails ?? [];
  const startEmails: PartyEmailInput[] =
    listed.length > 0
      ? listed.map((email) => ({
          email: email.email,
          ...(email.label !== null && email.label !== undefined ? { label: email.label } : {}),
          isPrimary: email.isPrimary,
        }))
      : contact?.email
        ? [{ email: contact.email, isPrimary: true }]
        : [];
  const [draft, setDraft] = useState({ savedCount: 0, values: empty });
  const values = draft.savedCount === state.savedCount ? draft.values : empty;
  // React resets the form after every action and the lists restore their defaults, so a refusal keeps
  // what was typed and a save starts again with none.
  const [phoneDraft, setPhoneDraft] = useState<{ savedCount: number; phones: PartyPhoneInput[] }>({
    savedCount: 0,
    phones: startPhones,
  });
  const phones = phoneDraft.savedCount === state.savedCount ? phoneDraft.phones : startPhones;
  const [emailDraft, setEmailDraft] = useState<{ savedCount: number; emails: PartyEmailInput[] }>({
    savedCount: 0,
    emails: startEmails,
  });
  const emails = emailDraft.savedCount === state.savedCount ? emailDraft.emails : startEmails;
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const onSavedRef = useRef(onSaved);
  useEffect(() => {
    onSavedRef.current = onSaved;
  });

  useEffect(() => {
    if (state.saved) {
      toast.success(state.saved);
      onSavedRef.current?.(state.contactId);
    }
    if (state.primaryTaken) toast.error(state.primaryTaken);
    if (state.error) summaryRef.current?.focus();
    else formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [state]);

  const submit = (
    <Button
      type="submit"
      form={formId}
      variant={inDialog ? 'primary' : 'secondary'}
      disabled={pending}
    >
      {pending ? 'Saving' : contact === undefined ? 'Add contact' : 'Save changes'}
    </Button>
  );
  const form = (
    <form id={formId} ref={formRef} action={formAction} noValidate className={styles.contactForm}>
      <input type="hidden" name="customerId" value={customerId} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {contact === undefined ? null : (
        <>
          <input type="hidden" name="contactId" value={contact.id} />
          <input type="hidden" name="expectedVersion" value={contact.version} />
        </>
      )}
      {requireEmail ? <input type="hidden" name="requireEmail" value="yes" /> : null}

      {state.error ? (
        <Alert ref={summaryRef} tabIndex={-1} tone="error" role="alert" title="Contact not saved">
          {state.error}
        </Alert>
      ) : null}
      <ContactFields
        // A saved contact empties the form: fresh fields, and phone and email lists back to one blank row.
        key={state.savedCount}
        values={values}
        onChange={(next) => setDraft({ savedCount: state.savedCount, values: next })}
        phones={phones}
        onPhonesChange={(next) => setPhoneDraft({ savedCount: state.savedCount, phones: next })}
        emails={emails}
        onEmailsChange={(next) => setEmailDraft({ savedCount: state.savedCount, emails: next })}
        errors={state.errors}
        // Editing: only the main contact's own box is locked; another contact's tick moves the main mark.
        primaryLock={
          contact === undefined ? (hasPrimary ? 'taken' : null) : contact.isPrimary ? 'keep' : null
        }
        requireEmail={requireEmail}
        hidePrimary={hidePrimary}
      />

      {inDialog ? null : <div className={styles.actions}>{submit}</div>}
    </form>
  );

  if (!inDialog) return form;

  return (
    <Dialog
      trigger={
        openProp === undefined && contact === undefined ? (
          <Button variant="tertiary" size="small">
            <span aria-hidden="true" className={styles.plus}>
              +
            </span>
            Add Contact
          </Button>
        ) : undefined
      }
      title={contact === undefined ? 'Add Contact' : 'Edit contact'}
      open={openProp ?? openedAt === state.savedCount}
      onOpenChange={(open) => {
        if (openProp === undefined) setOpenedAt(open ? state.savedCount : null);
        else onOpenChange?.(open);
      }}
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Close
            </Button>
          </DialogClose>
          {submit}
        </>
      }
    >
      {form}
    </Dialog>
  );
}

function ContactFields({
  values,
  onChange,
  phones,
  onPhonesChange,
  emails,
  onEmailsChange,
  errors,
  primaryLock,
  requireEmail,
  hidePrimary,
}: {
  values: ContactValues;
  onChange: (values: ContactValues) => void;
  phones: PartyPhoneInput[];
  onPhonesChange: (phones: PartyPhoneInput[]) => void;
  emails: PartyEmailInput[];
  onEmailsChange: (emails: PartyEmailInput[]) => void;
  errors: ContactFormState['errors'];
  /** Why the main-contact box is locked: another contact is main (`taken`), or this one is and must stay (`keep`). */
  primaryLock: 'taken' | 'keep' | null;
  requireEmail: boolean;
  hidePrimary: boolean;
}) {
  const primaryReasonId = useId();
  // Never send a tick the page knows is refused (the box was ticked before the page reloaded).
  const isPrimary = primaryLock === 'keep' || (values.isPrimary && primaryLock !== 'taken');
  const primaryReason =
    primaryLock === 'keep'
      ? KEEP_PRIMARY_REASON
      : primaryLock === 'taken'
        ? PRIMARY_TAKEN_REASON
        : null;
  const set =
    (field: ContactField) =>
    (e: { target: { value: string } }): void =>
      onChange({ ...values, [field]: e.target.value });

  return (
    <>
      <div className={styles.grid}>
        <Field label="Full name" error={errors.fullName}>
          {(control) => (
            <Input
              name="fullName"
              value={values.fullName}
              onChange={set('fullName')}
              maxLength={200}
              autoComplete="off"
              required
              {...control}
            />
          )}
        </Field>
        <Field label="Job title" optional error={errors.title}>
          {(control) => (
            <Input
              name="title"
              value={values.title}
              onChange={set('title')}
              maxLength={100}
              autoComplete="off"
              {...control}
            />
          )}
        </Field>
        <Field
          label="Email"
          {...(requireEmail
            ? { hint: 'Required so the invitation can be sent.' }
            : { optional: true, hint: 'Quotations are sent to the primary email.' })}
          error={errors.emails}
          className={styles.wide ?? ''}
        >
          {(control) => (
            <EmailListInput
              name="emails"
              aria-labelledby={control['aria-labelledby']}
              aria-describedby={control['aria-describedby']}
              defaultValue={emails}
              onChange={onEmailsChange}
              rowErrors={errors.emailRows}
              error={errors.emails}
            />
          )}
        </Field>
        <Field label="Country" error={errors.country}>
          {(control) => (
            <CountrySelect
              id={control.id}
              aria-labelledby={control['aria-labelledby']}
              aria-describedby={control['aria-describedby']}
              aria-invalid={control['aria-invalid']}
              name="country"
              required
              value={values.country as CountryCode}
              onChange={(country) => onChange({ ...values, country })}
            />
          )}
        </Field>
        <Field label="Phone" optional className={styles.wide ?? ''}>
          {(control) => (
            <PhoneListInput
              name="phones"
              aria-labelledby={control['aria-labelledby']}
              defaultValue={phones}
              defaultCountry={values.country as CountryCode}
              onChange={onPhonesChange}
              rowErrors={errors.phoneRows}
              error={errors.phones}
            />
          )}
        </Field>
      </div>
      {hidePrimary ? null : (
        <label className={styles.check}>
          <Checkbox
            name="isPrimary"
            checked={isPrimary}
            disabled={primaryLock !== null}
            aria-describedby={primaryReason !== null ? primaryReasonId : undefined}
            onCheckedChange={(nextChecked) => onChange({ ...values, isPrimary: nextChecked })}
          />
          Make this the main contact
        </label>
      )}
      {primaryReason !== null && !hidePrimary ? (
        <p id={primaryReasonId} className={styles.checkReason}>
          {primaryReason}
        </p>
      ) : null}
      <label className={styles.check}>
        <Checkbox
          name="receivesBilling"
          checked={values.receivesBilling}
          onCheckedChange={(nextChecked) => onChange({ ...values, receivesBilling: nextChecked })}
        />
        Billing contact
      </label>
    </>
  );
}
