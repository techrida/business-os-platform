// PartyReadinessService: the single authoritative Q-5 action-gate matrix. Every action's guard and the profile
// warnings call the same evaluate() over one snapshot, so they never disagree. `assertActionReady` is the helper
// Wave 3 services call before issuing invoices, sending quotations, inviting portal users, verifying, raising POs
// and paying out.
import {
  type PartyAction,
  type PartyEmail,
  type PartyReadinessDto,
  type PartyReadinessField,
  type PartyReadinessIssue,
  PARTY_ACTIONS,
} from '@bos/contracts';
import { partyContacts, vendors, vendorBankAccounts } from '@bos/db';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { AuthzService } from '../../platform/authz/authz.service';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import { loadContactEmails } from './party-contact-emails';
import { loadContactPhones } from './party-contact-phones';
import { PartiesCaller } from './parties.caller';
import { chooseBillingEmail, contactHasEmail, isNineDigitPan } from './parties.normalize';
import { loadPartyRoles, loadPartyRow, partyNotFound, type PartyQuery } from './parties.shared';

/** One live contact, as the readiness matrix reads it. */
export interface ReadinessContact {
  id: string;
  fullName: string;
  isPrimary: boolean;
  receivesBilling: boolean;
  portalContact: boolean;
  emailNorm: string | null;
  emails: readonly PartyEmail[];
  hasPhone: boolean;
}

/** Everything the matrix looks at, loaded once for a party (or built for a pre-create check). */
export interface PartyReadinessSnapshot {
  partyId: string | null;
  legalName: string | null;
  country: string;
  addressLine: string | null;
  addressCity: string | null;
  panVatNo: string | null;
  contacts: readonly ReadinessContact[];
  hasVendorRole: boolean;
  vendorStatus: string | null;
  activeBankAccount: boolean;
}

const ACTION_LABELS: Record<PartyAction, string> = {
  create: 'saving a party',
  send_quotation: 'sending a quotation',
  issue_tax_invoice: 'issuing a tax invoice',
  email_invoice: 'emailing an invoice',
  invite_to_portal: 'inviting to the portal',
  submit_verification: 'submitting verification',
  approve_verification: 'approving verification',
  raise_po: 'raising a purchase order',
  record_bill: 'recording a bill',
  pay_out: 'paying out',
};

function hasAddress(snapshot: PartyReadinessSnapshot): boolean {
  return (
    snapshot.addressLine !== null &&
    snapshot.addressCity !== null &&
    snapshot.addressLine.trim() !== '' &&
    snapshot.addressCity.trim() !== ''
  );
}

function primaryContactOf(contacts: readonly ReadinessContact[]): ReadinessContact | undefined {
  return contacts.find((contact) => contact.isPrimary) ?? contacts[0];
}

/**
 * The pure Q-5 matrix: returns the action's readiness DTO and every field that blocks it, in a stable order.
 * Partner-only organizations have no action gate of their own (OQ-3); the same rules only look at the data the
 * requested action needs.
 */
export function evaluatePartyReadiness(
  action: PartyAction,
  snapshot: PartyReadinessSnapshot,
): PartyReadinessDto {
  const issues: PartyReadinessIssue[] = [];
  const add = (field: PartyReadinessField, message: string): void => {
    issues.push({ field, message });
  };

  switch (action) {
    case 'create': {
      if (snapshot.legalName === null || snapshot.legalName.trim() === '') {
        add('legal_name', 'Enter the organization legal name');
      }
      if (!snapshot.contacts.some((contact) => contact.fullName.trim() !== '')) {
        add('contact_name', 'Add a contact with a name');
      }
      break;
    }
    case 'send_quotation': {
      if (!snapshot.contacts.some((contact) => contactHasEmail(contact))) {
        add('contact_email', 'Add an email address on a contact before sending a quotation');
      }
      break;
    }
    case 'issue_tax_invoice': {
      if (!hasAddress(snapshot)) {
        add('address', 'Add the party address (street and city) before issuing a tax invoice');
      }
      if (snapshot.country === 'NP' && !isNineDigitPan(snapshot.panVatNo)) {
        add(
          'pan_vat_no',
          'A domestic buyer needs a 9-digit PAN or VAT number before issuing a tax invoice',
        );
      }
      break;
    }
    case 'email_invoice': {
      const hasBillingEmail = snapshot.contacts.some(
        (contact) =>
          contact.receivesBilling && chooseBillingEmail(contact, contact.emails) !== null,
      );
      if (!hasBillingEmail) {
        add(
          'billing_contact_email',
          'Add a billing contact with an email before emailing an invoice',
        );
      }
      break;
    }
    case 'invite_to_portal': {
      const flagged = snapshot.contacts.filter((contact) => contact.portalContact);
      const eligible =
        flagged.length > 0
          ? flagged.some((contact) => contactHasEmail(contact))
          : (() => {
              const contact = primaryContactOf(snapshot.contacts);
              return contact !== undefined && contactHasEmail(contact);
            })();
      if (!eligible) {
        add('contact_email', 'The portal contact needs an email address');
      }
      break;
    }
    case 'submit_verification':
    case 'approve_verification': {
      if (!hasAddress(snapshot)) {
        add('address', 'Add the party address (street and city) before verification');
      }
      if (snapshot.country === 'NP' && !isNineDigitPan(snapshot.panVatNo)) {
        add('pan_vat_no', 'A domestic party needs a 9-digit PAN or VAT number before verification');
      }
      const primary = primaryContactOf(snapshot.contacts);
      if (primary === undefined) {
        add('contact_phone', 'Add a primary contact with a phone or email');
        add('contact_email', 'Add a primary contact with a phone or email');
      } else {
        const email = contactHasEmail(primary);
        if (!primary.hasPhone && !email) {
          add('contact_phone', 'The primary contact needs a phone or email');
          add('contact_email', 'The primary contact needs a phone or email');
        }
      }
      break;
    }
    case 'raise_po':
    case 'record_bill': {
      if (!snapshot.hasVendorRole || snapshot.vendorStatus !== 'approved') {
        add('vendor_approved', 'The vendor must be approved before raising documents or bills');
      }
      break;
    }
    case 'pay_out': {
      if (!snapshot.hasVendorRole || snapshot.vendorStatus !== 'approved') {
        add('vendor_approved', 'The vendor must be approved before paying out');
      }
      if (!snapshot.activeBankAccount) {
        add('active_bank_account', 'Add an active vendor bank account before paying out');
      }
      break;
    }
  }

  return {
    partyId: snapshot.partyId,
    action,
    ready: issues.length === 0,
    issues,
  };
}

export const PARTY_NOT_READY_CODE = 'party_not_ready';

@Injectable()
export class PartyReadinessService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly caller: PartiesCaller,
  ) {}

  /** A pre-create readiness check (quick-create): partyId is null, legal_name and contact_name are required. */
  preCreateReadiness(input: {
    legalName?: string | null;
    contactFullName?: string | null;
  }): PartyReadinessDto {
    return evaluatePartyReadiness('create', {
      partyId: null,
      legalName: input.legalName ?? null,
      country: 'NP',
      addressLine: null,
      addressCity: null,
      panVatNo: null,
      contacts: [
        {
          id: 'pre-create',
          fullName: input.contactFullName ?? '',
          isPrimary: true,
          receivesBilling: false,
          portalContact: false,
          emailNorm: null,
          emails: [],
          hasPhone: false,
        },
      ],
      hasVendorRole: false,
      vendorStatus: null,
      activeBankAccount: false,
    });
  }

  /**
   * GET /v1/parties/:id/readiness: one action's readiness when `action` is given, else every action in
   * PARTY_ACTIONS order.
   */
  async readiness(partyId: string): Promise<PartyReadinessDto[]>;
  async readiness(partyId: string, action: PartyAction): Promise<PartyReadinessDto>;
  async readiness(
    partyId: string,
    action?: PartyAction,
  ): Promise<PartyReadinessDto | PartyReadinessDto[]> {
    const { scope, actor, principal } = this.caller.current();
    this.authz.assert('partners.read');
    if (principal.orgKind !== 'staff' && principal.partyId !== partyId) throw partyNotFound();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        if (action !== undefined) return this.checkAction(tx, scope, partyId, action);
        return this.checkAll(tx, scope, partyId);
      },
      READ_ONLY,
    );
  }

  /** Every action's readiness for one party, in PARTY_ACTIONS order. 404 when the party is not in the tenant. */
  async checkAll(q: PartyQuery, scope: TxScope, partyId: string): Promise<PartyReadinessDto[]> {
    const snapshot = await this.loadSnapshot(q, scope.tenantId, partyId);
    if (snapshot === null) throw partyNotFound();
    return PARTY_ACTIONS.map((action) => evaluatePartyReadiness(action, snapshot));
  }

  /** One action's readiness for one party. 404 when the party is not in the tenant. */
  async checkAction(
    q: PartyQuery,
    scope: TxScope,
    partyId: string,
    action: PartyAction,
  ): Promise<PartyReadinessDto> {
    const snapshot = await this.loadSnapshot(q, scope.tenantId, partyId);
    if (snapshot === null) throw partyNotFound();
    return evaluatePartyReadiness(action, snapshot);
  }

  /**
   * Wave 3 helper: throws 409 `party_not_ready` naming every missing field when the action is blocked; returns
   * the readiness DTO otherwise. Runs on the caller's transaction so the snapshot and the write share one view.
   */
  async assertActionReady(
    q: PartyQuery,
    scope: TxScope,
    partyId: string,
    action: PartyAction,
  ): Promise<PartyReadinessDto> {
    const readiness = await this.checkAction(q, scope, partyId, action);
    if (!readiness.ready) {
      const missing = readiness.issues.map((issue) => issue.message).join('; ');
      throw new ConflictException({
        code: PARTY_NOT_READY_CODE,
        message: `Complete the party profile before ${ACTION_LABELS[action]}: ${missing}.`,
        details: { action },
      });
    }
    return readiness;
  }

  /** Loads the snapshot the matrix evaluates: party fields, live contacts with phones/emails, vendor state. */
  async loadSnapshot(
    q: PartyQuery,
    tenantId: string,
    partyId: string,
  ): Promise<PartyReadinessSnapshot | null> {
    const party = await loadPartyRow(q, tenantId, partyId);
    if (party === undefined) return null;
    const roles = (await loadPartyRoles(q, tenantId, [partyId])).get(partyId) ?? [];
    const hasVendorRole = roles.includes('vendor');

    const [vendorRow] = await q
      .select({ status: vendors.status })
      .from(vendors)
      .where(and(eq(vendors.tenantId, tenantId), eq(vendors.id, partyId)))
      .limit(1);
    let activeBankAccount = false;
    if (hasVendorRole) {
      const [bank] = await q
        .select({ id: vendorBankAccounts.id })
        .from(vendorBankAccounts)
        .where(
          and(
            eq(vendorBankAccounts.tenantId, tenantId),
            eq(vendorBankAccounts.vendorId, partyId),
            eq(vendorBankAccounts.status, 'active'),
          ),
        )
        .limit(1);
      activeBankAccount = bank !== undefined;
    }

    const contactRows = await q
      .select({
        id: partyContacts.id,
        fullName: partyContacts.fullName,
        isPrimary: partyContacts.isPrimary,
        receivesBilling: partyContacts.receivesBilling,
        portalContact: partyContacts.portalContact,
        emailNorm: partyContacts.emailNorm,
      })
      .from(partyContacts)
      .where(
        and(
          eq(partyContacts.tenantId, tenantId),
          eq(partyContacts.partyId, partyId),
          isNull(partyContacts.removedAt),
        ),
      )
      .orderBy(
        sql`${partyContacts.isPrimary} DESC`,
        asc(partyContacts.sortOrder),
        asc(partyContacts.fullName),
        asc(partyContacts.id),
      );
    const contactIds = contactRows.map((row) => row.id);
    const emails = await loadContactEmails(q, tenantId, contactIds);
    const phones = await loadContactPhones(q, tenantId, contactIds);
    const contacts: ReadinessContact[] = contactRows.map((row) => ({
      id: row.id,
      fullName: row.fullName,
      isPrimary: row.isPrimary,
      receivesBilling: row.receivesBilling,
      portalContact: row.portalContact,
      emailNorm: row.emailNorm,
      emails: emails.get(row.id) ?? [],
      hasPhone: (phones.get(row.id) ?? []).length > 0,
    }));

    return {
      partyId: party.id,
      legalName: party.legalName,
      country: party.country,
      addressLine: party.addressLine,
      addressCity: party.addressCity,
      panVatNo: party.panVatNo,
      contacts,
      hasVendorRole,
      vendorStatus: vendorRow?.status ?? null,
      activeBankAccount,
    };
  }
}
