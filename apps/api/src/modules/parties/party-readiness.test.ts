import type { PartyEmail } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  evaluatePartyReadiness,
  type PartyReadinessSnapshot,
  type ReadinessContact,
} from './party-readiness.service';

const PARTY_ID = '11111111-1111-4111-8111-111111111111';

function contact(over: Partial<ReadinessContact> = {}): ReadinessContact {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    fullName: 'Sita Sharma',
    isPrimary: true,
    receivesBilling: false,
    portalContact: false,
    emailNorm: null,
    emails: [],
    hasPhone: false,
    ...over,
  };
}

function snapshot(over: Partial<PartyReadinessSnapshot> = {}): PartyReadinessSnapshot {
  return {
    partyId: PARTY_ID,
    legalName: 'Acme Pvt. Ltd.',
    country: 'NP',
    addressLine: null,
    addressCity: null,
    panVatNo: null,
    contacts: [contact()],
    hasVendorRole: false,
    vendorStatus: null,
    activeBankAccount: false,
    ...over,
  };
}

const fields = (action: Parameters<typeof evaluatePartyReadiness>[0], s: PartyReadinessSnapshot) =>
  evaluatePartyReadiness(action, s).issues.map((issue) => issue.field);

describe('Q-5 action-gate matrix', () => {
  it('create requires legal_name and contact_name', () => {
    expect(fields('create', snapshot({ legalName: null, contacts: [] }))).toEqual([
      'legal_name',
      'contact_name',
    ]);
    expect(evaluatePartyReadiness('create', snapshot()).ready).toBe(true);
    expect(evaluatePartyReadiness('create', snapshot()).partyId).toBe(PARTY_ID);
  });

  it('send_quotation requires a contact email', () => {
    expect(fields('send_quotation', snapshot())).toEqual(['contact_email']);
    expect(
      evaluatePartyReadiness(
        'send_quotation',
        snapshot({ contacts: [contact({ emails: [{ email: 'a@b.co', isPrimary: true }] })] }),
      ).ready,
    ).toBe(true);
  });

  it('issue_tax_invoice requires address and a 9-digit PAN for a domestic buyer', () => {
    expect(fields('issue_tax_invoice', snapshot())).toEqual(['address', 'pan_vat_no']);
    expect(
      evaluatePartyReadiness(
        'issue_tax_invoice',
        snapshot({
          addressLine: 'Durbar Marg 1',
          addressCity: 'Kathmandu',
          panVatNo: '123456789',
        }),
      ).ready,
    ).toBe(true);
    expect(
      fields(
        'issue_tax_invoice',
        snapshot({
          addressLine: 'Durbar Marg 1',
          addressCity: 'Kathmandu',
          panVatNo: '12345',
        }),
      ),
    ).toEqual(['pan_vat_no']);
    expect(
      evaluatePartyReadiness(
        'issue_tax_invoice',
        snapshot({
          country: 'US',
          addressLine: '1 Market St',
          addressCity: 'San Francisco',
          panVatNo: null,
        }),
      ).ready,
    ).toBe(true);
  });

  it('email_invoice requires a billing contact with a billing-labelled or primary email', () => {
    expect(fields('email_invoice', snapshot())).toEqual(['billing_contact_email']);
    const billingEmails: PartyEmail[] = [
      { email: 'primary@acme.co', label: 'work', isPrimary: true },
      { email: 'billing@acme.co', label: 'billing', isPrimary: false },
    ];
    expect(
      evaluatePartyReadiness(
        'email_invoice',
        snapshot({
          contacts: [
            contact({ receivesBilling: true, emails: billingEmails, emailNorm: 'primary@acme.co' }),
          ],
        }),
      ).ready,
    ).toBe(true);
    expect(
      evaluatePartyReadiness(
        'email_invoice',
        snapshot({
          contacts: [
            contact({
              receivesBilling: true,
              emails: [{ email: 'only@acme.co', isPrimary: true }],
              emailNorm: 'only@acme.co',
            }),
          ],
        }),
      ).ready,
    ).toBe(true);
    // A billing flag on a contact with no email does not satisfy the gate.
    expect(
      fields(
        'email_invoice',
        snapshot({ contacts: [contact({ receivesBilling: true, emailNorm: null })] }),
      ),
    ).toEqual(['billing_contact_email']);
  });

  it('invite_to_portal needs an email on the portal-flagged contact (or the primary when none flagged)', () => {
    expect(
      evaluatePartyReadiness(
        'invite_to_portal',
        snapshot({ contacts: [contact({ emailNorm: 'primary@acme.co' })] }),
      ).ready,
    ).toBe(true);
    expect(
      fields(
        'invite_to_portal',
        snapshot({
          contacts: [
            contact({ emailNorm: 'primary@acme.co' }),
            contact({
              id: '33333333-3333-4333-8333-333333333333',
              isPrimary: false,
              portalContact: true,
              emailNorm: null,
            }),
          ],
        }),
      ),
    ).toEqual(['contact_email']);
  });

  it('submit/approve verification needs address, domestic PAN and a reachable primary contact', () => {
    for (const action of ['submit_verification', 'approve_verification'] as const) {
      expect(fields(action, snapshot())).toEqual([
        'address',
        'pan_vat_no',
        'contact_phone',
        'contact_email',
      ]);
      const base = snapshot({
        addressLine: 'Durbar Marg 1',
        addressCity: 'Kathmandu',
        panVatNo: '123456789',
      });
      expect(
        evaluatePartyReadiness(action, {
          ...base,
          contacts: [contact({ emails: [{ email: 'a@b.co', isPrimary: true }] })],
        }).ready,
      ).toBe(true);
      expect(
        evaluatePartyReadiness(action, {
          ...base,
          contacts: [contact({ hasPhone: true })],
        }).ready,
      ).toBe(true);
      expect(
        evaluatePartyReadiness(action, {
          ...base,
          country: 'US',
          panVatNo: null,
          contacts: [],
        }).issues.map((issue) => issue.field),
      ).toEqual(['contact_phone', 'contact_email']);
    }
  });

  it('raise_po, record_bill and pay_out require an approved vendor and (for payout) a bank account', () => {
    expect(fields('raise_po', snapshot())).toEqual(['vendor_approved']);
    expect(fields('record_bill', snapshot())).toEqual(['vendor_approved']);
    expect(
      evaluatePartyReadiness(
        'raise_po',
        snapshot({ hasVendorRole: true, vendorStatus: 'approved' }),
      ).ready,
    ).toBe(true);
    expect(fields('pay_out', snapshot())).toEqual(['vendor_approved', 'active_bank_account']);
    expect(fields('pay_out', snapshot({ hasVendorRole: true, vendorStatus: 'approved' }))).toEqual([
      'active_bank_account',
    ]);
    expect(
      evaluatePartyReadiness(
        'pay_out',
        snapshot({ hasVendorRole: true, vendorStatus: 'approved', activeBankAccount: true }),
      ).ready,
    ).toBe(true);
  });
});
