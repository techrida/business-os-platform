'use client';
// The Company and Contact person fields of New lead (BOS-UI-002): search-and-create comboboxes over the shared
// Combobox. Typing searches what the user may read; the LAST row is the highlighted default, so Enter (or saving
// without picking) keeps the typed text as a new name, exactly as a plain input did. While matches are shown it reads
// "Continue with a new Lead" and keeps the typed text and any chosen customer link; with no matches it is
// Create "<typed text>". A lead stays quick to create: nothing is linked or verified unless the user picks a record.
// - Company: groups "Customers" (picking one links it, fills the company and its country) and "Already a lead" (opens
//   that lead, fills nothing; each option names its title and stage). Editing the text after a pick unlinks it.
// - Contact person: the linked customer's contacts, then Create "<text>"; without a linked customer it is a plain input.
import {
  CountryCodeSchema,
  countryName,
  STAGE_CATALOGUE,
  type CountryCode,
  type LeadStage,
} from '@bos/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';

import { type CompanySearcher, useCompanySearch } from '@/app/(app)/leads/_lib/use-company-search';
import type { ContactLoader, LeadContactOption } from '@/app/(app)/leads/_lib/customer-contacts';
import { Combobox } from '@/components/ui/combobox';
import type { ComboboxOption } from '@/components/ui/combobox-model';
import { Input, type FieldControlProps } from '@/components/ui/field';
import {
  activityCreateAction,
  activityPairedAction,
  activityRecord,
  isActivityActive,
} from '@/lib/activity-bridge';

const CUSTOMER_PREFIX = 'c:';
const LEAD_PREFIX = 'l:';
export const CUSTOMERS_GROUP = 'Customers';
export const LEADS_GROUP = 'Already a lead';
export const CONTINUE_NEW_LEAD = 'Continue with a new Lead';

/** What picking a customer hands the form. */
export interface PickedCustomer {
  id: string;
  name: string;
  country: CountryCode | null;
}

const createLabel = (text: string) => `Create "${text}"`;

function leadStageLabel(stage: LeadStage): string {
  return STAGE_CATALOGUE.find((s) => s.recordKind === 'lead' && s.code === stage)?.label ?? stage;
}

export function CompanyField({
  control,
  text,
  onTextChange,
  linkedCustomerId,
  onPick,
  onUnlink,
  search,
  delayMs,
  onOpenLead,
}: {
  control: FieldControlProps;
  text: string;
  onTextChange: (text: string) => void;
  linkedCustomerId: string | null;
  onPick: (customer: PickedCustomer) => void;
  /** The text was edited or cleared after a pick: the customer is no longer the one named. */
  onUnlink: () => void;
  /** Where the suggestions come from; without it the field is a plain input with only Create. */
  search?: CompanySearcher | undefined;
  delayMs?: number | undefined;
  /** Opens a lead of the "Already a lead" group. */
  onOpenLead?: ((leadId: string) => void) | undefined;
}) {
  const matches = useCompanySearch(text, search, delayMs);
  const inputRef = useRef<HTMLInputElement>(null);
  const companyControl = 'ws.leads.new.company';
  const emitSelection = (
    stage: 'choose' | 'clear' | 'results',
    choice: string,
    extra?: Record<string, string | number | boolean | null>,
  ) => {
    if (!isActivityActive()) return;
    const active = typeof document === 'undefined' ? null : document.activeElement;
    const paired = activityPairedAction(active, inputRef.current) ?? activityCreateAction();
    activityRecord('selection', stage, {
      ...(paired ? { action: paired } : {}),
      control: companyControl,
      detail: { choice, ...(extra ?? {}) },
    });
  };
  useEffect(() => {
    if (matches.length > 0) emitSelection('results', 'duplicate_hint', { count: matches.length });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches]);
  const [open, setOpen] = useState(false);
  const options = useMemo<ComboboxOption[]>(() => {
    // Customers first, then leads; the API's own order (strongest match first) holds inside each group.
    const customers = matches.filter((m) => m.kind === 'customer');
    const leads = matches.filter((m) => m.kind === 'lead');
    return [
      ...customers.map((m) => ({
        id: `${CUSTOMER_PREFIX}${m.id}`,
        label: m.label,
        description: [m.pan ? `PAN ${m.pan}` : null, m.number, countryLabel(m.country)]
          .filter(Boolean)
          .join(' · '),
        group: CUSTOMERS_GROUP,
      })),
      ...leads.map((m) => {
        const stage = m.stage === undefined ? undefined : leadStageLabel(m.stage);
        const description = [stage, m.title === undefined ? undefined : m.label]
          .filter((part): part is string => part !== undefined && part !== '')
          .join(' ');
        return {
          id: `${LEAD_PREFIX}${m.id}`,
          label: m.title ?? m.label,
          ...(description === '' ? {} : { description }),
          group: LEADS_GROUP,
        };
      }),
    ];
  }, [matches]);

  return (
    <>
      <Combobox
        id={control.id}
        maxLength={200}
        name="companyName"
        labelledBy={control['aria-labelledby']}
        describedBy={control['aria-describedby']}
        invalid={control['aria-invalid'] === true}
        required
        searchIcon
        keepOrder
        serverFiltered
        defaultActive="add"
        groupThreshold={0}
        ungroupedLabel=""
        options={options}
        inputValue={text}
        inputRef={inputRef}
        activity={companyControl}
        emitActivity={false}
        onInputChange={(next) => {
          if (linkedCustomerId !== null) {
            emitSelection('clear', 'type_unlinked', { cleared: true });
            onUnlink();
          }
          onTextChange(next);
        }}
        value={linkedCustomerId === null ? '' : `${CUSTOMER_PREFIX}${linkedCustomerId}`}
        onChange={(id) => {
          if (id === '') {
            if (linkedCustomerId !== null) onUnlink();
          } else if (id.startsWith(LEAD_PREFIX)) {
            emitSelection('choose', 'open_existing_lead');
            onOpenLead?.(id.slice(LEAD_PREFIX.length));
          } else if (id.startsWith(CUSTOMER_PREFIX)) {
            const customerId = id.slice(CUSTOMER_PREFIX.length);
            const found = matches.find((m) => m.kind === 'customer' && m.id === customerId);
            if (found !== undefined) {
              emitSelection('choose', 'select_customer');
              const country = CountryCodeSchema.safeParse(found.country);
              onPick({
                id: found.id,
                name: found.label,
                country: country.success ? country.data : null,
              });
            }
          }
        }}
        open={open}
        onOpenChange={setOpen}
        addOption={{
          always: true,
          label: (text) => (matches.length > 0 ? CONTINUE_NEW_LEAD : createLabel(text)),
          // Continuing keeps the typed company text, the other inputs and a chosen customer link.
          onAdd: () =>
            emitSelection('choose', matches.length > 0 ? 'continue_new' : 'create_new'),
        }}
        emptyText="Type at least 3 letters to search customers and leads."
        noMatchText="No matching customer or lead."
        placeholder="Search a customer, or type a new company"
      />
      {linkedCustomerId !== null ? (
        <input type="hidden" name="customerId" value={linkedCustomerId} />
      ) : null}
    </>
  );
}

function countryLabel(code: string | undefined): string | undefined {
  const parsed = CountryCodeSchema.safeParse(code);
  return parsed.success ? countryName(parsed.data) : undefined;
}

export function ContactField({
  control,
  text,
  onTextChange,
  customerId,
  linkedContactId,
  onPick,
  onUnlink,
  loadContacts,
  required = true,
}: {
  control: FieldControlProps;
  text: string;
  onTextChange: (text: string) => void;
  /** The linked customer; null makes this a plain input. */
  customerId: string | null;
  linkedContactId: string | null;
  onPick: (contact: { id: string; name: string }) => void;
  onUnlink: () => void;
  loadContacts?: ContactLoader | undefined;
  required?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<{
    customerId: string;
    contacts: LeadContactOption[];
  } | null>(null);
  useEffect(() => {
    if (customerId === null || loadContacts === undefined) return;
    const controller = new AbortController();
    loadContacts(customerId, controller.signal).then(
      (contacts) => {
        if (!controller.signal.aborted) setLoaded({ customerId, contacts });
      },
      () => {
        // A failed list leaves only Create "<text>": the lead can still be saved with a typed name.
        if (!controller.signal.aborted) setLoaded({ customerId, contacts: [] });
      },
    );
    return () => controller.abort();
  }, [customerId, loadContacts]);

  const contacts = loaded?.customerId === customerId ? loaded.contacts : null;
  const options = useMemo<ComboboxOption[]>(
    () =>
      (contacts ?? []).map((c) => ({
        id: c.id,
        label: c.name,
        description: c.detail ?? undefined,
      })),
    [contacts],
  );

  if (customerId === null) {
    return (
      <Input
        name="contactName"
        value={text}
        onChange={(e) => onTextChange(e.target.value)}
        maxLength={200}
        required={required}
        {...control}
      />
    );
  }
  return (
    <>
      <Combobox
        id={control.id}
        maxLength={200}
        name="contactName"
        labelledBy={control['aria-labelledby']}
        describedBy={control['aria-describedby']}
        invalid={control['aria-invalid'] === true}
        required={required}
        searchIcon
        keepOrder
        defaultActive="add"
        groupThreshold={Number.POSITIVE_INFINITY}
        options={options}
        inputValue={text}
        activity="ws.leads.new.contact"
        onInputChange={(next) => {
          onTextChange(next);
          if (linkedContactId !== null) onUnlink();
        }}
        value={linkedContactId ?? ''}
        onChange={(id) => {
          if (id === '') {
            if (linkedContactId !== null) onUnlink();
            return;
          }
          const found = contacts?.find((c) => c.id === id);
          if (found !== undefined) onPick({ id: found.id, name: found.name });
        }}
        open={open}
        onOpenChange={setOpen}
        addOption={{
          always: true,
          label: createLabel,
          onAdd: () => {
            if (linkedContactId !== null) onUnlink();
          },
        }}
        emptyText="This customer has no contacts yet. Type a new name."
        noMatchText="No matching contact."
        placeholder="Search this customer's contacts, or type a new name"
      />
      {linkedContactId !== null ? (
        <input type="hidden" name="contactId" value={linkedContactId} />
      ) : null}
    </>
  );
}
