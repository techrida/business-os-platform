import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  P7_SUPPLY_SETTING_DEFAULTS,
  SETTING_DEFAULTS,
  SETTING_KEYS,
  SETTINGS,
} from './settings.js';

const schemas = SETTINGS as unknown as Readonly<Record<string, z.ZodType>>;
const defaults = SETTING_DEFAULTS as unknown as Readonly<Record<string, unknown>>;

const EXPECTED_DEFAULTS = {
  'procurement.min_quotes.exempt_below_npr': null,
  'procurement.match.tax_npr': '0',
  'procurement.po_default_terms': '',
  'procurement.po_ack_reminder_days': 3,
  'inventory.adjustment.management_npr': null,
  'inventory.count.blind_default': true,
  'outbound.vendor_emails': false,
  'outbound.vendor_payment_status': false,
};

describe('Supply settings (P7)', () => {
  it('declares the eight Supply keys with their defaults', () => {
    expect(P7_SUPPLY_SETTING_DEFAULTS).toEqual(EXPECTED_DEFAULTS);
    for (const [key, value] of Object.entries(EXPECTED_DEFAULTS)) {
      expect(SETTING_KEYS as readonly string[], key).toContain(key);
      expect(defaults[key], key).toEqual(value);
    }
  });

  it.each([
    [null, 'procurement.min_quotes.exempt_below_npr', true],
    ['0', 'procurement.min_quotes.exempt_below_npr', true],
    ['250000.50', 'procurement.min_quotes.exempt_below_npr', true],
    ['-1', 'procurement.min_quotes.exempt_below_npr', false],
    ['1.234', 'procurement.min_quotes.exempt_below_npr', false],
    ['0', 'procurement.match.tax_npr', true],
    [null, 'procurement.match.tax_npr', false],
    ['', 'procurement.po_default_terms', true],
    ['x'.repeat(10000), 'procurement.po_default_terms', true],
    ['x'.repeat(10001), 'procurement.po_default_terms', false],
    [1, 'procurement.po_ack_reminder_days', true],
    [60, 'procurement.po_ack_reminder_days', true],
    [0, 'procurement.po_ack_reminder_days', false],
    [61, 'procurement.po_ack_reminder_days', false],
    [2.5, 'procurement.po_ack_reminder_days', false],
    [null, 'inventory.adjustment.management_npr', true],
    ['100000', 'inventory.adjustment.management_npr', true],
    ['abc', 'inventory.adjustment.management_npr', false],
    [true, 'inventory.count.blind_default', true],
    ['true', 'inventory.count.blind_default', false],
  ])('validates %j for %s as %s', (value, key, ok) => {
    expect(schemas[key]?.safeParse(value).success).toBe(ok);
  });

  it('keeps both vendor switches off and boolean only', () => {
    for (const key of ['outbound.vendor_emails', 'outbound.vendor_payment_status']) {
      expect(defaults[key], key).toBe(false);
      expect(schemas[key]?.safeParse(true).success, key).toBe(true);
      expect(schemas[key]?.safeParse(false).success, key).toBe(true);
      expect(schemas[key]?.safeParse('true').success, key).toBe(false);
    }
  });
});
