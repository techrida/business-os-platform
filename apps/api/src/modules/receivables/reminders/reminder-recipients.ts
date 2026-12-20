// Who gets a payment reminder and the stop-rule facts that do not depend on the step (unit C25, US-310). No Nest: the
// reminder service and the reminders job both call these inside their own transaction (the tables have the tenant
// row rule, so the caller's withTx or runInTenant sets the tenant).
// Recipients (names/commercial/keys.md:163): the customer's billing contacts (C31: receives_billing, not removed) and
// its active portal users whose role grants portal.invoice.read, one entry per lower-cased email.
import {
  customers,
  idpOrgs,
  organizations,
  parties,
  paymentPromises,
  payments,
  userRoles,
  users,
} from '@bos/db';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';

import { type RoleCache } from '../../../platform/authz/role-cache';
import { type DbTransaction } from '../../../platform/db/db.module';
import { type TxScope } from '../../../platform/db/tx';
import type { BillingRecipient } from '../../parties/party-contacts.service';
import { readOpenHoldInvoiceIds } from '../holds/open-holds';

export interface ReminderRecipient {
  name: string;
  email: string;
  emailNorm: string;
}

/** The party-contacts port the reminder email path needs (PartyContactsService in the app). */
export interface BillingRecipientsPort {
  resolveBillingRecipients(
    tx: DbTransaction,
    scope: TxScope,
    partyId: string,
  ): Promise<BillingRecipient[]>;
}

/** Imported names can be an old email address even after a contact's current email changes. */
function safeRecipientName(name: string | null, fallback: string): string {
  const trimmed = name?.trim();
  return !trimmed || /\S@\S/.test(trimmed) ? fallback : trimmed;
}

/** Billing contacts of the customer and its active portal users who may read invoices, one per lower-cased email. */
export async function readReminderRecipients(
  tx: DbTransaction,
  scope: TxScope,
  roles: Pick<RoleCache, 'rolesGranting'>,
  customerPartyId: string,
  billing: BillingRecipientsPort,
): Promise<ReminderRecipient[]> {
  const contacts = await billing.resolveBillingRecipients(tx, scope, customerPartyId);
  // The portal invoice filter allows only the tenant's default entity (portal-billing.visibleTo).
  const [defaultEntity] = await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(
      and(
        eq(organizations.tenantId, scope.tenantId),
        eq(organizations.id, scope.organizationId),
        eq(organizations.isDefault, true),
      ),
    );
  const roleKeys =
    defaultEntity === undefined
      ? []
      : await roles.rolesGranting(scope.tenantId, 'portal.invoice.read');
  const portalUsers =
    roleKeys.length === 0
      ? []
      : await tx
          .selectDistinct({ name: users.displayName, email: users.email })
          .from(users)
          .innerJoin(
            idpOrgs,
            and(eq(idpOrgs.id, users.idpOrgId), eq(idpOrgs.tenantId, users.tenantId)),
          )
          .innerJoin(
            userRoles,
            and(eq(userRoles.userId, users.id), eq(userRoles.tenantId, users.tenantId)),
          )
          .where(
            and(
              eq(users.tenantId, scope.tenantId),
              eq(users.status, 'active'),
              isNotNull(users.email),
              eq(idpOrgs.kind, 'customer'),
              eq(idpOrgs.partyId, customerPartyId),
              inArray(userRoles.roleKey, roleKeys),
            ),
          );

  const byEmail = new Map<string, ReminderRecipient>();
  const add = (r: ReminderRecipient) => {
    if (!byEmail.has(r.emailNorm)) byEmail.set(r.emailNorm, r);
  };
  for (const c of contacts) {
    const emailNorm = c.email.trim().toLowerCase();
    if (emailNorm !== '') {
      const name = safeRecipientName(c.fullName, 'Billing contact');
      add({ name, email: c.email, emailNorm });
    }
  }
  for (const u of portalUsers) {
    if (u.email === null) continue;
    const emailNorm = u.email.trim().toLowerCase();
    // IdP sync can leave the display name empty or equal to the email. Never copy an address into the masked log.
    add({ name: safeRecipientName(u.name, 'Portal user'), email: u.email, emailNorm });
  }
  return [...byEmail.values()].sort((a, b) =>
    a.emailNorm < b.emailNorm ? -1 : a.emailNorm > b.emailNorm ? 1 : 0,
  );
}

/** The stop-rule facts that do not depend on the step, for the given invoices of one customer. */
export interface CustomerFacts {
  customerName: string;
  optedOut: boolean;
  openHoldIds: Set<string>;
  openPromiseIds: Set<string>;
  /** Currencies with a payment of this customer still waiting for verification. */
  proofPendingCurrencies: Set<string>;
}

export async function readReminderFacts(
  tx: DbTransaction,
  scope: TxScope,
  customerPartyId: string,
  invoiceIds: readonly string[],
): Promise<CustomerFacts> {
  const [customer] = await tx
    .select({ legalName: parties.legalName, optedOut: customers.remindersOptOut })
    .from(customers)
    .innerJoin(parties, and(eq(parties.tenantId, customers.tenantId), eq(parties.id, customers.id)))
    .where(and(eq(customers.tenantId, scope.tenantId), eq(customers.id, customerPartyId)))
    .limit(1);
  const openHoldIds = await readOpenHoldInvoiceIds(tx, scope, invoiceIds);
  const promises =
    invoiceIds.length === 0
      ? []
      : await tx
          .select({ invoiceId: paymentPromises.invoiceId })
          .from(paymentPromises)
          .where(
            and(
              eq(paymentPromises.tenantId, scope.tenantId),
              eq(paymentPromises.organizationId, scope.organizationId),
              inArray(paymentPromises.invoiceId, [...invoiceIds]),
              eq(paymentPromises.status, 'open'),
            ),
          );
  const proofs = await tx
    .selectDistinct({ currency: payments.currency })
    .from(payments)
    .where(
      and(
        eq(payments.tenantId, scope.tenantId),
        eq(payments.organizationId, scope.organizationId),
        eq(payments.customerPartyId, customerPartyId),
        eq(payments.status, 'submitted'),
      ),
    );
  return {
    customerName: customer?.legalName ?? 'Customer',
    optedOut: customer?.optedOut ?? false,
    openHoldIds,
    openPromiseIds: new Set(promises.map((p) => p.invoiceId)),
    proofPendingCurrencies: new Set(proofs.map((p) => p.currency)),
  };
}
