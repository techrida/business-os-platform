import type { PartyAction, PartyReadinessDto } from '@bos/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  ContactReadinessBadge,
  contactReadinessWarnings,
  partyReadinessMessages,
  PartyReadinessWarning,
} from './party-readiness';

const PARTY_ID = '11111111-1111-4111-8111-111111111111';

function readiness(
  action: PartyAction,
  ready: boolean,
  issues: PartyReadinessDto['issues'] = [],
): PartyReadinessDto {
  return { partyId: PARTY_ID, action, ready, issues };
}

const addressIssue = {
  field: 'address' as const,
  message: 'Add the party address (street and city) before issuing a tax invoice',
};
const panIssue = {
  field: 'pan_vat_no' as const,
  message: 'A domestic buyer needs a 9-digit PAN or VAT number before issuing a tax invoice',
};

describe('partyReadinessMessages', () => {
  it('lists every distinct blocking message once, in order', () => {
    const rows = [
      readiness('issue_tax_invoice', false, [addressIssue, panIssue]),
      readiness('submit_verification', false, [
        addressIssue,
        {
          field: 'pan_vat_no',
          message: 'A domestic party needs a 9-digit PAN or VAT number before verification',
        },
      ]),
      readiness('send_quotation', true),
    ];
    expect(partyReadinessMessages(rows)).toEqual([
      addressIssue.message,
      panIssue.message,
      'A domestic party needs a 9-digit PAN or VAT number before verification',
    ]);
  });

  it('narrows to the actions it is given', () => {
    const rows = [
      readiness('issue_tax_invoice', false, [addressIssue]),
      readiness('send_quotation', false, [
        {
          field: 'contact_email',
          message: 'Add an email address on a contact before sending a quotation',
        },
      ]),
    ];
    expect(partyReadinessMessages(rows, ['send_quotation'])).toEqual([
      'Add an email address on a contact before sending a quotation',
    ]);
  });

  it('is empty when every reported action is ready', () => {
    expect(partyReadinessMessages([readiness('create', true)])).toEqual([]);
  });
});

describe('PartyReadinessWarning', () => {
  it('renders nothing while every action is ready', () => {
    expect(
      renderToStaticMarkup(
        createElement(PartyReadinessWarning, {
          readiness: [readiness('create', true), readiness('send_quotation', true)],
        }),
      ),
    ).toBe('');
  });

  it('renders one warning box listing each missing detail', () => {
    const html = renderToStaticMarkup(
      createElement(PartyReadinessWarning, {
        readiness: [readiness('issue_tax_invoice', false, [addressIssue, panIssue])],
        editHref: '/parties/111/edit',
      }),
    );
    expect(html).toContain('Some actions are blocked until this profile is complete');
    expect(html).toContain(addressIssue.message);
    expect(html).toContain(panIssue.message);
    expect(html).toContain('href="/parties/111/edit"');
    expect(html).toContain('Edit details');
  });

  it('uses the caller title and omits the link when no edit href is given', () => {
    const html = renderToStaticMarkup(
      createElement(PartyReadinessWarning, {
        readiness: [
          readiness('raise_po', false, [
            { field: 'vendor_approved', message: 'The vendor must be approved' },
          ]),
        ],
        title: 'Cannot raise a purchase order yet',
        actions: ['raise_po'],
      }),
    );
    expect(html).toContain('Cannot raise a purchase order yet');
    expect(html).not.toContain('Edit details');
  });

  it('shows only the actions it is asked about', () => {
    const html = renderToStaticMarkup(
      createElement(PartyReadinessWarning, {
        readiness: [
          readiness('issue_tax_invoice', false, [addressIssue]),
          readiness('pay_out', false, [
            { field: 'active_bank_account', message: 'Add an active vendor bank account' },
          ]),
        ],
        actions: ['pay_out'],
      }),
    );
    expect(html).toContain('Add an active vendor bank account');
    expect(html).not.toContain(addressIssue.message);
  });
});

describe('contactReadinessWarnings', () => {
  it('counts either the email list or the legacy single address as an email', () => {
    expect(
      contactReadinessWarnings({
        emails: [{ email: 'sita@example.com' }],
        phones: [{ e164: '+9779812345678' }],
      }),
    ).toEqual({ missingEmail: false, missingPhone: false });
    expect(contactReadinessWarnings({ email: 'sita@example.com', phones: [] })).toEqual({
      missingEmail: false,
      missingPhone: true,
    });
    expect(contactReadinessWarnings({ email: '  ', emails: [], phones: [] })).toEqual({
      missingEmail: true,
      missingPhone: true,
    });
  });
});

describe('ContactReadinessBadge', () => {
  const render = (contact: Parameters<typeof ContactReadinessBadge>[0]['contact']) =>
    renderToStaticMarkup(createElement(ContactReadinessBadge, { contact }));

  it('renders nothing when the contact can be reached both ways', () => {
    expect(
      render({
        emails: [{ email: 'sita@example.com' }],
        phones: [{ e164: '+9779812345678' }],
      }),
    ).toBe('');
  });

  it('names the missing channel', () => {
    expect(render({ emails: [{ email: 'sita@example.com' }], phones: [] })).toContain('>No phone<');
    expect(render({ emails: [], phones: [{ e164: '+9779812345678' }] })).toContain('>No email<');
    expect(render({ emails: [], phones: [] })).toContain('>No email or phone<');
  });
});
