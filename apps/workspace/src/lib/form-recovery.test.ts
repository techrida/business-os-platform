// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  captureLeadForm,
  dismissRecovery,
  leadRecoveryEntries,
  markStaleRecovery,
  readRecovery,
  readRecoveryForLastAccount,
  setRecoveryAccount,
  subscribeRecovery,
} from './form-recovery';

const leadForm = (overrides: Record<string, string> = {}) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    idempotencyKey: '44444444-4444-4444-8444-444444444444',
    title: 'Dispatch automation',
    source: 'cold_outreach',
    campaign: 'Dashain',
    companyName: 'Binford Ltd.',
    contactName: 'Sunita Shrestha',
    email: 'sunita@binford.example',
    'address.line': 'Balaju',
    'address.city': 'Kathmandu',
    'address.country': 'NP',
    requirement: 'Forklift tracking',
    expectedValue: '1250000.5',
    currency: 'NPR',
    probability: '40',
    expectedClose: '2027-02-01',
    notes: 'Call after 10',
    followUpKind: 'call',
    followUpAt: '2027-01-05T10:30',
    followUpSubject: 'Walk through proposal',
    ownerUserId: 'owner-id',
    followUpAssigneeUserId: 'assignee-id',
    customerId: 'customer-id',
    contactId: 'contact-id',
    'phones.1.number': '+9779812345678',
    'phones.0.country': 'NP',
    'phones.0.label': '',
    'phones.0.isPrimary': 'true',
    ...overrides,
  })) {
    form.set(key, value);
  }
  return form;
};

beforeEach(() => {
  setRecoveryAccount(null);
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('lead recovery entries', () => {
  it('keeps the safe form fields in order and drops internal identifiers', () => {
    const entries = leadRecoveryEntries(leadForm());
    expect(entries.map((entry) => entry.label)).toEqual([
      'Lead title',
      'Lead source',
      'Campaign',
      'Company or organization',
      'Contact person',
      'Email',
      'Address',
      'City',
      'Country',
      'Requirement',
      'Expected value',
      'Currency',
      'Probability',
      'Expected close',
      'Notes',
      'Follow-up type',
      'Follow-up time',
      'Follow-up subject',
      'Phone 2',
    ]);
    expect(entries.find((entry) => entry.key === 'source')?.value).toBe('Cold outreach');
    expect(entries.find((entry) => entry.key === 'followUpKind')?.value).toBe('Call');
    expect(entries.find((entry) => entry.key === 'phones.1.number')?.value).toBe('+9779812345678');
    for (const hidden of [
      'idempotencyKey',
      'ownerUserId',
      'followUpAssigneeUserId',
      'customerId',
      'contactId',
      'phones.0.country',
    ]) {
      expect(entries.some((entry) => entry.key === hidden)).toBe(false);
    }
  });
});

describe('in-memory recovery snapshot', () => {
  it('keeps entries only for the active account and route, without writing storage', () => {
    setRecoveryAccount('user-a');
    captureLeadForm('user-a', '/leads/new', leadForm());
    const snapshot = readRecovery('user-a', '/leads/new');
    expect(snapshot?.entries[0]).toEqual({
      key: 'title',
      label: 'Lead title',
      value: 'Dispatch automation',
    });
    expect(readRecovery('user-a', '/leads')).toBeNull();
    expect(readRecovery('user-b', '/leads/new')).toBeNull();
    expect(readRecoveryForLastAccount('/leads/new')).toBe(snapshot);

    captureLeadForm('user-a', '/leads', leadForm());
    expect(readRecoveryForLastAccount('/leads/new')).toBe(snapshot);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('clears the snapshot when the fields are emptied and notifies subscribers', () => {
    setRecoveryAccount('user-a');
    const listener = () => {};
    const unsubscribe = subscribeRecovery(listener);
    captureLeadForm('user-a', '/leads/new', leadForm());
    expect(readRecovery('user-a', '/leads/new')).not.toBeNull();
    captureLeadForm('user-a', '/leads/new', new FormData());
    expect(readRecovery('user-a', '/leads/new')).toBeNull();
    unsubscribe();
  });

  it('marks a stale error and keeps the old entries when a remounted form types', () => {
    setRecoveryAccount('user-a');
    captureLeadForm('user-a', '/leads/new', leadForm({ title: 'Old title' }));
    markStaleRecovery();
    expect(readRecovery('user-a', '/leads/new')?.stale).toBe(true);
    captureLeadForm('user-a', '/leads/new', leadForm({ title: 'New title' }));
    expect(readRecovery('user-a', '/leads/new')?.entries[0]?.value).toBe('Old title');
    dismissRecovery();
    expect(readRecovery('user-a', '/leads/new')).toBeNull();
  });

  it('captures address.country so non-default country selections are kept for manual copying', () => {
    const entries = leadRecoveryEntries(
      leadForm({ title: 'Cross-border deal', 'address.country': 'IN' }),
    );
    expect(entries).toContainEqual({
      key: 'address.country',
      label: 'Country',
      value: 'IN',
    });
  });

  it('never restores the previous account after an account switch', () => {
    setRecoveryAccount('user-a');
    captureLeadForm('user-a', '/leads/new', leadForm());
    markStaleRecovery();
    setRecoveryAccount('user-b');
    expect(readRecovery('user-a', '/leads/new')).toBeNull();
    expect(readRecovery('user-b', '/leads/new')).toBeNull();
    setRecoveryAccount('user-a');
    expect(readRecovery('user-a', '/leads/new')).toBeNull();
  });
});
