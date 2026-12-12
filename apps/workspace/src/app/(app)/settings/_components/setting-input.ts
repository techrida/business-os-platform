// Turns what a settings form submitted into a value for PUT /v1/admin/settings/:key. Serves the NFR
// "configuration changes are versioned": the value is checked against the shared SETTINGS schema
// here, so the admin sees the problem next to the field; the API checks it again and is the authority.
import {
  PercentFourDecimals,
  SETTINGS,
  ScheduleLineInputSchema,
  type ScheduleTemplate,
  type SettingKey,
} from '@bos/contracts';
import type { z } from 'zod';

import { isDefaultValue } from '@/components/settings/default-value';

import {
  SCHEDULE_KIND_LABEL,
  SCHEDULE_KINDS,
  scheduleSummary,
  type ScheduleKind,
  type ScheduleRowValue,
  type SettingFieldValue,
} from './setting-fields';

export type SettingInput = { ok: true; value: unknown } | { ok: false; message: string };

const WHOLE_NUMBER = /^[0-9]+$/;

function isTypedValue(input: SettingFieldValue | readonly string[]): input is SettingFieldValue {
  return !Array.isArray(input);
}

function parseWholeNumber(
  raw: string,
  message: string,
): { ok: true; value: number } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!WHOLE_NUMBER.test(trimmed)) return { ok: false, message };
  return { ok: true, value: Number(trimmed) };
}

/** Checks one billing schedule's rows and serialises them (trimmed), or says what is wrong. */
function scheduleRows(
  rows: readonly ScheduleRowValue[],
): { ok: true; rows: ScheduleTemplate } | { ok: false; message: string } {
  if (rows.length === 0) return { ok: false, message: 'Add at least one billing row.' };
  if (rows.length > 12) return { ok: false, message: 'Use at most 12 billing rows.' };
  const serialised: ScheduleTemplate = [];
  for (const row of rows) {
    const label = row.label.trim();
    if (label === '') return { ok: false, message: 'Enter a label for every row.' };
    if (label.length > 100) {
      return { ok: false, message: 'Each row label must be 100 characters or fewer.' };
    }
    const pct = row.percent.trim();
    if (!PercentFourDecimals.safeParse(pct).success) {
      return { ok: false, message: 'Enter a percentage from 0 to 100 for every row.' };
    }
    // A default schedule never holds 'time': that line is a T&M order's budget (C22), not a template row.
    const trigger = ScheduleLineInputSchema.shape.trigger.safeParse(row.trigger);
    if (!trigger.success) {
      return { ok: false, message: 'Choose a valid billing trigger for every row.' };
    }
    serialised.push({ label, percent: pct, trigger: trigger.data });
  }
  const summary = scheduleSummary(rows);
  if (summary.status === 'short' || summary.status === 'over') {
    return {
      ok: false,
      message: `Percentages must add up to 100%. ${summary.actionText}.`,
    };
  }
  if (summary.status === 'invalid') {
    return { ok: false, message: 'Enter a percentage from 0 to 100 for every row.' };
  }
  return { ok: true, rows: serialised };
}

function parseTypedField(key: SettingKey, input: SettingFieldValue): SettingInput {
  switch (key) {
    case 'currency.enabled': {
      if (input.kind !== 'currencies')
        return { ok: false, message: 'Select at least one currency.' };
      return validateAgainstSchema(key, [...input.values]);
    }
    case 'approvals.sla_defaults': {
      if (input.kind !== 'sla')
        return { ok: false, message: 'Enter valid reminder and escalation times.' };
      const remind = parseWholeNumber(
        input.value.remindAfterHours,
        'Remind after must be a whole number of hours (at least 1).',
      );
      if (!remind.ok) return remind;
      if (remind.value < 1) {
        return { ok: false, message: 'Remind after must be at least 1 hour.' };
      }
      const escalate = parseWholeNumber(
        input.value.escalateAfterHours,
        'Escalate after must be a whole number of hours (at least 1).',
      );
      if (!escalate.ok) return escalate;
      if (escalate.value < 1) {
        return { ok: false, message: 'Escalate after must be at least 1 hour.' };
      }
      if (escalate.value <= remind.value) {
        return { ok: false, message: 'Escalate after must be later than remind after.' };
      }
      return validateAgainstSchema(key, {
        remindAfterHours: remind.value,
        escalateAfterHours: escalate.value,
        escalateTo: { role: input.value.escalateToRole },
      });
    }
    case 'sales.default_schedule': {
      if (input.kind !== 'schedule')
        return { ok: false, message: 'Enter a valid billing schedule.' };
      const result = scheduleRows(input.rows);
      if (!result.ok) return result;
      return validateAgainstSchema(key, result.rows);
    }
    case 'sales.default_schedule_by_kind': {
      if (input.kind !== 'scheduleByKind')
        return { ok: false, message: 'Enter a valid billing schedule.' };
      const out: Partial<Record<ScheduleKind, ScheduleTemplate>> = {};
      for (const kind of SCHEDULE_KINDS) {
        const result = scheduleRows(input.rows[kind]);
        if (!result.ok) {
          return { ok: false, message: `${SCHEDULE_KIND_LABEL[kind]}: ${result.message}` };
        }
        out[kind] = result.rows;
      }
      return validateAgainstSchema(key, {
        goods: out.goods,
        service: out.service,
        mixed: out.mixed,
      });
    }
    case 'fx.max_rate_age_days':
    case 'quotation.validity_days': {
      if (input.kind !== 'text')
        return { ok: false, message: 'Enter a whole number of days, such as 7.' };
      const parsed = parseWholeNumber(input.value, 'Enter a whole number of days, such as 7.');
      if (!parsed.ok) return parsed;
      if (parsed.value < 1 || parsed.value > 365) {
        return { ok: false, message: 'Enter a whole number from 1 to 365.' };
      }
      return validateAgainstSchema(key, parsed.value);
    }
    case 'procurement.min_quotes': {
      if (input.kind !== 'text')
        return { ok: false, message: 'Enter a whole number of quotes, such as 3.' };
      const parsed = parseWholeNumber(input.value, 'Enter a whole number of quotes, such as 3.');
      if (!parsed.ok) return parsed;
      if (parsed.value < 1 || parsed.value > 10) {
        return { ok: false, message: 'Enter a whole number from 1 to 10.' };
      }
      return validateAgainstSchema(key, parsed.value);
    }
    case 'tax.vat_rate':
    case 'procurement.match.qty_pct':
    case 'procurement.match.price_pct': {
      if (input.kind !== 'text') {
        return {
          ok: false,
          message: 'Enter a percentage from 0 to 100 with up to two decimal places.',
        };
      }
      const trimmed = input.value.trim();
      const result = validateAgainstSchema(key, trimmed);
      if (!result.ok) {
        return {
          ok: false,
          message: 'Enter a percentage from 0 to 100 with up to two decimal places.',
        };
      }
      return result;
    }
    case 'procurement.match.price_npr':
    case 'procurement.match.tax_npr':
    case 'procurement.band.management_npr':
    case 'procurement.band.founder_npr':
    case 'sales.delivery_hold.management_npr': {
      if (input.kind !== 'text') {
        return {
          ok: false,
          message: 'Enter an amount of 0 or more with up to two decimal places.',
        };
      }
      const trimmed = input.value.trim();
      const result = validateAgainstSchema(key, trimmed);
      if (!result.ok) {
        return {
          ok: false,
          message: 'Enter an amount of 0 or more with up to two decimal places.',
        };
      }
      return result;
    }
    case 'crm.default_lead_owner': {
      // The empty choice is the Sales head: the API stores it as null.
      if (input.kind !== 'text') return { ok: false, message: 'Choose a person from the list.' };
      const trimmed = input.value.trim();
      if (trimmed === '') return validateAgainstSchema(key, null);
      const result = validateAgainstSchema(key, trimmed);
      return result.ok ? result : { ok: false, message: 'Choose a person from the list.' };
    }
    case 'outbound.payment_reminders':
    case 'outbound.payment_notices':
    case 'outbound.customer_statement':
    case 'outbound.contract_signing':
    case 'outbound.vendor_emails':
    case 'outbound.vendor_payment_status':
    case 'approvals.enforce_same_person_block':
    case 'users.self_profile_edit': {
      if (input.kind !== 'boolean') return { ok: false, message: 'Choose on or off.' };
      return validateAgainstSchema(key, input.value);
    }
    case 'documents.scan_enabled': {
      if (input.kind !== 'boolean') return { ok: false, message: 'Choose on or off.' };
      return validateAgainstSchema(key, input.value);
    }
    case 'entity.pan_vat_no': {
      if (input.kind !== 'text') return { ok: false, message: 'Enter a valid PAN or VAT number.' };
      const trimmed = input.value.trim();
      return validateAgainstSchema(key, trimmed === '' ? null : trimmed);
    }
    case 'inventory.adjustment.management_npr': {
      // Empty means Management approves every adjustment: the API stores it as null.
      if (input.kind !== 'text') {
        return {
          ok: false,
          message: 'Enter an amount of 0 or more with up to two decimal places.',
        };
      }
      const trimmed = input.value.trim();
      if (trimmed === '') return validateAgainstSchema(key, null);
      const result = validateAgainstSchema(key, trimmed);
      if (result.ok) return result;
      return {
        ok: false,
        message: 'Enter an amount of 0 or more with up to two decimal places.',
      };
    }
    case 'procurement.min_quotes.exempt_below_npr': {
      // Empty means no exemption: the API stores it as null.
      if (input.kind !== 'text') {
        return {
          ok: false,
          message: 'Enter an amount of 0 or more with up to two decimal places.',
        };
      }
      const trimmed = input.value.trim();
      if (trimmed === '') return validateAgainstSchema(key, null);
      const result = validateAgainstSchema(key, trimmed);
      if (result.ok) return result;
      return {
        ok: false,
        message: 'Enter an amount of 0 or more with up to two decimal places.',
      };
    }
    case 'procurement.po_ack_reminder_days': {
      if (input.kind !== 'text')
        return { ok: false, message: 'Enter a whole number of days, such as 3.' };
      const parsed = parseWholeNumber(input.value, 'Enter a whole number of days, such as 3.');
      if (!parsed.ok) return parsed;
      if (parsed.value < 1 || parsed.value > 60) {
        return { ok: false, message: 'Enter a whole number from 1 to 60.' };
      }
      return validateAgainstSchema(key, parsed.value);
    }
    case 'procurement.po_default_terms': {
      if (input.kind !== 'text') {
        return { ok: false, message: 'Enter the terms as text, up to 10,000 characters.' };
      }
      const trimmed = input.value.trim();
      if (trimmed.length > 10000) {
        return { ok: false, message: 'Enter the terms as text, up to 10,000 characters.' };
      }
      return validateAgainstSchema(key, trimmed);
    }
    case 'inventory.count.blind_default': {
      if (input.kind !== 'boolean') return { ok: false, message: 'Choose on or off.' };
      return validateAgainstSchema(key, input.value);
    }
    default: {
      if (input.kind !== 'text') return { ok: false, message: 'Enter a valid value.' };
      return validateAgainstSchema(key, input.value.trim());
    }
  }
}

function parseRawStrings(key: SettingKey, raw: readonly string[]): SettingInput {
  let value: unknown;
  switch (key) {
    case 'currency.enabled':
      value = [...raw];
      break;
    case 'approvals.sla_defaults':
    case 'sales.default_schedule':
    case 'sales.default_schedule_by_kind':
      try {
        value = JSON.parse(raw[0] ?? '') as unknown;
      } catch {
        return { ok: false, message: 'The text is not valid JSON.' };
      }
      break;
    case 'entity.pan_vat_no': {
      // The form sends an empty string for "none"; the stored value for none is null.
      const text = (raw[0] ?? '').trim();
      value = text === '' ? null : text;
      break;
    }
    case 'entity.address': {
      const text = (raw[0] ?? '').trim();
      if (text === '') {
        value = null;
        break;
      }
      try {
        value = JSON.parse(text) as unknown;
      } catch {
        return { ok: false, message: 'The text is not valid JSON.' };
      }
      break;
    }
    case 'fx.max_rate_age_days':
    case 'quotation.validity_days': {
      // Digits only: Number() would also take '1e1', '0x10', '7.5' and ' ', which are not day counts.
      const text = (raw[0] ?? '').trim();
      if (!WHOLE_NUMBER.test(text)) {
        return { ok: false, message: 'Enter a whole number of days, such as 7.' };
      }
      value = Number(text);
      break;
    }
    case 'procurement.min_quotes': {
      // Digits only, as for the day counts above: Number() would also take '1e1', '0x10' and '7.5'.
      const text = (raw[0] ?? '').trim();
      if (!WHOLE_NUMBER.test(text)) {
        return { ok: false, message: 'Enter a whole number of quotes, such as 3.' };
      }
      value = Number(text);
      break;
    }
    default:
      value = (raw[0] ?? '').trim();
  }
  return validateAgainstSchema(key, value);
}

function validateAgainstSchema(key: SettingKey, value: unknown): SettingInput {
  const schema: z.ZodType = SETTINGS[key];
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues.map((i) => i.message).join('; ') };
  }
  return { ok: true, value: parsed.data };
}

/**
 * Validates and serialises a setting value for PUT /v1/admin/settings/:key.
 * Accepts typed `SettingFieldValue` (from the SettingsForm controls) or legacy `readonly string[]`.
 */
export function parseSettingInput(
  key: SettingKey,
  input: SettingFieldValue | readonly string[],
): SettingInput {
  return isTypedValue(input) ? parseTypedField(key, input) : parseRawStrings(key, input);
}

/** True when a typed field draft parses cleanly and equals the built-in default (D32). */
export function isFieldAtDefault(key: SettingKey, draft: SettingFieldValue): boolean {
  const parsed = parseTypedField(key, draft);
  return parsed.ok && isDefaultValue(key, parsed.value);
}

/** The current value as text for display and for a prefilled field. */
export function settingValueText(value: unknown): string {
  // An unset value (the entity settings) shows as an empty field, not as the word "null".
  if (value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value.join(', ');
  return JSON.stringify(value, null, 2);
}
