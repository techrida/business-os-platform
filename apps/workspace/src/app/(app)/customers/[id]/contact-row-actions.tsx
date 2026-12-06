'use client';

import type { ContactDto, CountryCode } from '@bos/contracts';
import { useState } from 'react';

import { updateContactAction } from '@/components/p2/customers/actions';
import { ContactForm } from '@/components/p2/customers/contact-form';
import { RowMenu } from '@/components/ui/row-menu';

import { RemoveContactDialog } from './remove-contact-dialog';

/** The row menu of one contact (C31): Edit opens the contact form on it, Remove asks to confirm. */
export function ContactRowActions({
  contact,
  customerId,
  customerCountry,
  otherIsPrimary,
}: {
  contact: ContactDto;
  customerId: string;
  customerCountry: CountryCode;
  /** Another contact of this customer is the main one. */
  otherIsPrimary: boolean;
}) {
  const [open, setOpen] = useState<'edit' | 'remove' | null>(null);
  return (
    <>
      <RowMenu
        label={`Actions for ${contact.fullName}`}
        items={[
          { label: 'Edit', onSelect: () => setOpen('edit') },
          { label: 'Remove', onSelect: () => setOpen('remove') },
        ]}
      />
      {open === 'edit' ? (
        <ContactForm
          // A newer saved version starts the edit again from it, so an old draft is never sent with the new version.
          key={contact.version}
          action={updateContactAction}
          customerId={customerId}
          // An edit is guarded by the contact's version, not an idempotency key.
          idempotencyKey={contact.id}
          contact={contact}
          hasPrimary={otherIsPrimary}
          requireEmail={false}
          customerCountry={customerCountry}
          inDialog
          open
          onOpenChange={(next) => setOpen(next ? 'edit' : null)}
          onSaved={() => setOpen(null)}
        />
      ) : null}
      {open === 'remove' ? (
        <RemoveContactDialog
          contact={contact}
          customerId={customerId}
          open
          onOpenChange={(next) => setOpen(next ? 'remove' : null)}
        />
      ) : null}
    </>
  );
}
