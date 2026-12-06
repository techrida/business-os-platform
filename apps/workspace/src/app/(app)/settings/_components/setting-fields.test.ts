import { describe, expect, it } from 'vitest';

import { SETTING_COPY, settingLabel, toFieldValue } from './setting-fields';

describe('setting labels', () => {
  it('names a percent setting without % because its box shows the sign', () => {
    for (const entry of Object.values(SETTING_COPY)) {
      if (entry?.kind === 'percent') expect(entry.label).not.toContain('%');
    }
    expect(settingLabel('procurement.match.qty_pct')).toBe('Quantity tolerance');
    expect(settingLabel('procurement.match.price_pct')).toBe('Price tolerance');
  });

  it('keeps NPR and days on labels whose plain box shows no unit', () => {
    expect(settingLabel('procurement.match.price_npr')).toBe('Price tolerance (NPR)');
    expect(settingLabel('quotation.validity_days')).toBe('Quotation validity (days)');
  });

  it('says the self-profile setting covers portal users too', () => {
    const help = SETTING_COPY['users.self_profile_edit']?.help ?? '';
    expect(help).toMatch(/staff/i);
    expect(help).toMatch(/portal/i);
  });
});

describe('Purchasing setting words (S06)', () => {
  it('words the four Purchasing settings S06 adds', () => {
    expect(settingLabel('procurement.min_quotes.exempt_below_npr')).toBe(
      'One quote is enough at or below (NPR)',
    );
    expect(SETTING_COPY['procurement.min_quotes.exempt_below_npr']?.help).toBe(
      'Leave empty for no exemption.',
    );
    expect(settingLabel('procurement.match.tax_npr')).toBe('Tax difference allowed per line (NPR)');
    expect(SETTING_COPY['procurement.po_default_terms']?.kind).toBe('longtext');
    expect(settingLabel('procurement.po_default_terms')).toBe('Default terms and conditions');
    expect(settingLabel('procurement.po_ack_reminder_days')).toBe('Remind the vendor after (days)');
    expect(toFieldValue('longtext', 'Net 30')).toEqual({ kind: 'text', value: 'Net 30' });
    expect(Object.keys(SETTING_COPY)).not.toContain('outbound.vendor_emails');
  });
});
