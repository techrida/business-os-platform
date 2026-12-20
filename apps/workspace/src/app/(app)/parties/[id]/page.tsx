import {
  countryName,
  formatPartyPhoneForPrint,
  PARTY_ROLES,
  type PartyContactDto,
  type PartyDto,
  type PartyReadinessDto,
  type PartyRole,
} from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { AttachRoleForm } from '@/components/p2/parties/attach-role-form';
import { ContactEditor } from '@/components/p2/parties/contact-editor';
import {
  formatPartyAddress,
  isGuid,
  PARTY_KIND_LABEL,
  ROLE_LABEL,
  ROLE_TONE,
  ROLE_WRITE_PERMISSION,
} from '@/components/p2/parties/model';
import styles from '@/components/p2/parties/parties.module.css';
import { ContactReadinessBadge, PartyReadinessWarning } from '@/components/p2/party-readiness';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { getParty, getPartyReadiness } from '@/lib/api-parties';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { when } from '@/lib/kernel-format';

export const metadata: Metadata = { title: 'Party · Business OS' };
export const dynamic = 'force-dynamic';

function ContactFlags({ contact }: { contact: PartyContactDto }) {
  const flags: string[] = [];
  if (contact.isPrimary) flags.push('Main contact');
  if (contact.receivesBilling) flags.push('Billing');
  if (contact.receivesProcurement) flags.push('Procurement');
  if (contact.portalContact) flags.push('Portal');
  if (flags.length === 0) return null;
  return (
    <div className={styles.flags}>
      {flags.map((flag) => (
        <Badge key={flag} tone={flag === 'Main contact' ? 'info' : 'neutral'}>
          {flag}
        </Badge>
      ))}
    </div>
  );
}

function ContactDetails({ contact }: { contact: PartyContactDto }) {
  const emails =
    contact.emails.length > 0
      ? contact.emails
      : contact.email === null
        ? []
        : [{ email: contact.email, isPrimary: true }];
  return (
    <div>
      {emails.length > 0 ? (
        <ul>
          {emails.map((email) => (
            <li key={email.email}>
              <a href={`mailto:${email.email}`}>{email.email}</a>
              {'label' in email && email.label ? ` · ${email.label}` : ''}
              {email.isPrimary ? ' · Primary' : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.contactMeta}>No email</p>
      )}
      {contact.phones.length > 0 ? (
        <ul>
          {contact.phones.map((phone) => (
            <li key={phone.e164}>
              {formatPartyPhoneForPrint(phone.e164)}
              {phone.label ? ` · ${phone.label}` : ''}
              {phone.isPrimary ? ' · Primary' : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.contactMeta}>No phone</p>
      )}
    </div>
  );
}

export default async function PartyPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const path = `/parties/${id}`;
  const session = await requireStaffSession(path);

  let party: PartyDto;
  try {
    party = await getParty(session, id);
  } catch (err) {
    const f = failureOf(err);
    if (f.status === 404) notFound();
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Parties', href: '/parties' }, { label: 'Party' }]} />
        <Alert
          tone={f.status === 403 ? 'info' : 'error'}
          role="alert"
          title={f.status === 403 ? 'You cannot open this party' : 'This party did not load'}
          actions={f.status !== 403 ? <a href={path}>Try again</a> : null}
        >
          {f.message}
        </Alert>
      </Page>
    );
  }

  let readiness: PartyReadinessDto[] = [];
  try {
    readiness = await getPartyReadiness(session, id);
  } catch {
    readiness = [];
  }
  const grants = await getGrants(session);
  const roleWrite = (role: PartyRole) => hasGrant(grants, ROLE_WRITE_PERMISSION[role]);
  const attachableRoles = PARTY_ROLES.filter(
    (role) => !party.roles.includes(role) && roleWrite(role),
  );
  const mayEditContacts = party.roles.some((role) => roleWrite(role));
  const { created } = await searchParams;

  const contacts = party.contacts ?? [];
  const hasPrimary = contacts.some((contact) => contact.isPrimary);
  const facts: Fact[] = [
    { key: 'code', label: 'Party code', value: party.code },
    {
      key: 'aliases',
      label: 'Legacy codes',
      value:
        party.aliases.length === 0 ? 'None' : party.aliases.map((alias) => alias.code).join(', '),
    },
    { key: 'legalName', label: 'Legal name', value: party.legalName },
    {
      key: 'website',
      label: 'Website',
      value:
        party.website === null ? (
          'Not set'
        ) : (
          <a href={party.website} target="_blank" rel="noreferrer">
            {party.website}
          </a>
        ),
    },
    { key: 'panVatNo', label: 'PAN/VAT', value: party.panVatNo ?? 'Not set' },
    { key: 'industry', label: 'Industry', value: party.industry ?? 'Not set' },
    { key: 'kind', label: 'Legal form', value: PARTY_KIND_LABEL[party.kind] },
    { key: 'vatRegistered', label: 'VAT registered', value: party.vatRegistered ? 'Yes' : 'No' },
    { key: 'address', label: 'Address', value: formatPartyAddress(party) ?? 'Not set', wide: true },
    { key: 'country', label: 'Country', value: countryName(party.country) },
    { key: 'currency', label: 'Default currency', value: party.defaultCurrency ?? 'Not set' },
    { key: 'updated', label: 'Updated', value: when(party.updatedAt, 'date') },
  ];

  const actions = (
    <>
      {party.roles.includes('customer') ? (
        <LinkButton
          href={`/customers/${encodeURIComponent(party.id)}`}
          variant="secondary"
          size="medium"
        >
          Open customer record
        </LinkButton>
      ) : null}
      {party.roles.includes('vendor') ? (
        <LinkButton
          href={`/vendors/${encodeURIComponent(party.id)}`}
          variant="secondary"
          size="medium"
        >
          Open vendor record
        </LinkButton>
      ) : null}
    </>
  );

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Parties', href: '/parties' }, { label: party.legalName }]} />
      {created === '1' ? (
        <Alert tone="success" role="status">
          Party created.
        </Alert>
      ) : null}
      <PageHeader
        title={party.legalName}
        status={
          <div className={styles.flags}>
            {party.roles.map((role) => (
              <Badge key={role} tone={ROLE_TONE[role]}>
                {ROLE_LABEL[role]}
              </Badge>
            ))}
          </div>
        }
        description={party.code}
        actions={actions}
      />

      <div className={styles.stack}>
        <PartyReadinessWarning readiness={readiness} />

        <Panel title="Organization">
          <FactList facts={facts} />
        </Panel>

        <Panel title="Roles" description="Every role this organization holds at once.">
          <div className={styles.flags}>
            {party.roles.map((role) => (
              <Badge key={role} tone={ROLE_TONE[role]}>
                {ROLE_LABEL[role]}
              </Badge>
            ))}
          </div>
          {attachableRoles.length > 0 ? (
            <AttachRoleForm partyId={party.id} roles={attachableRoles} />
          ) : null}
        </Panel>

        <Panel title="Contacts" description="Shared by every role of this organization.">
          {contacts.length === 0 ? (
            <p className={styles.contactMeta}>No contacts yet.</p>
          ) : (
            <ul className={styles.contactList}>
              {contacts.map((contact) => (
                <li key={contact.id} className={styles.contact}>
                  <div className={styles.contactHead}>
                    <strong>{contact.fullName}</strong>
                    {contact.title !== null ? (
                      <span className={styles.contactMeta}>{contact.title}</span>
                    ) : null}
                    <ContactReadinessBadge contact={contact} />
                  </div>
                  <ContactFlags contact={contact} />
                  <ContactDetails contact={contact} />
                  {mayEditContacts ? (
                    <Disclosure title={`Edit ${contact.fullName}`}>
                      <ContactEditor
                        partyId={party.id}
                        partyCountry={party.country}
                        contact={contact}
                        hasPrimary={hasPrimary}
                      />
                    </Disclosure>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {mayEditContacts ? (
          <Panel title="Add contact" description="Add another shared contact to this organization.">
            <ContactEditor
              partyId={party.id}
              partyCountry={party.country}
              hasPrimary={hasPrimary}
            />
          </Panel>
        ) : null}
      </div>
    </Page>
  );
}
