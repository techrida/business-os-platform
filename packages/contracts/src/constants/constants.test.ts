import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import * as root from '../index.js';
import * as constants from './index.js';

// The plain constants and pure helpers client files read. They live in the zod-free constants entry so a client file
// can take them without pulling the whole schema bundle into the browser; the root still exports every one of them.
const MOVED = [
  'ACCESS_LEVELS',
  'ACTIVITY_SUBJECT_KEYS',
  'CUSTOMER_RELATIONSHIPS',
  'LEAD_STAGES',
  'OPPORTUNITY_STAGES',
  'VERIFICATION_STATUSES',
  'ALLOWED_MIME',
  'MAX_UPLOAD_BYTES',
  'PDF_PREPARE_WITHIN_MS',
  'CHANGE_REQUEST_STATUSES',
  'CURRENCIES',
  'ISO_COUNTRIES',
  'DEFAULT_COUNTRY',
  'DOCUMENT_LAYOUT_LABELS',
  'DEFAULT_NUMBER_SYSTEMS',
  'TERM_PRESET_KIND_LABELS',
  'MIN_SEARCH_LENGTH',
  'DEFAULT_ROWS',
  'ROWS_OPTIONS',
  'DEPARTMENT_STATUSES',
  'DEPARTMENT_NAME_MIN',
  'DEPARTMENT_NAME_MAX',
  'DEPARTMENT_JOB_TITLE_MAX',
  'HANDOVER_STATUSES',
  'HANDOVER_CHECKLIST_ITEMS',
  'INVOICE_KINDS',
  'INVOICE_STATUSES',
  'SETTLEMENT_STATUSES',
  'MAX_PARTY_PHONES',
  'MAX_PARTY_EMAILS',
  'EMAIL_LABELS',
  'PARTY_ROLES',
  'PARTY_KINDS',
  'PARTY_ALIAS_KINDS',
  'PARTY_ACTIONS',
  'PARTY_READINESS_FIELDS',
  'PARTY_NEAR_MATCH_REASONS',
  'PARTY_IMPORT_RESOLUTIONS',
  'MEMO_STATUSES',
  'MEMO_MAX_RECOMMENDERS',
  'MONEY_LIMITS',
  'RATE_LIMITS',
  'QUANTITY_LIMITS',
  'PERCENT_LIMITS',
  'decimalPattern',
  'PAYMENT_STATUSES',
  'PAYMENT_METHODS',
  'PM_PRIORITIES',
  'PM_RELATION_TYPES',
  'PROJECT_STATUSES',
  'PR_REQUEST_TYPES',
  'QUOTATION_STATUSES',
  'SALES_ORDER_STATUSES',
  'SUPPLY_TYPES',
  'UNKNOWN_ACCOUNT_LABEL',
  'expenseAccountLabel',
  'VENDOR_STATUSES',
  'VENDOR_KINDS',
  'PAGE_ERROR_ROUTE_MAX',
  'PAGE_ERROR_DIGEST_PATTERN',
  // The optional pure helpers whose bodies use only moved names, `import type` and built-ins.
  'missingHandoverItems',
  'trimPercent',
  'formatHsCode',
  'companyBankAccountLabel',
  'hasBlockingObservation',
  'timesheetEntryEditable',
] as const;

const DIR = __dirname;

describe('the constants entry', () => {
  it('holds the moved names, imports no zod, and the root still exports them', () => {
    const entry = constants as Record<string, unknown>;
    const all = root as Record<string, unknown>;
    for (const name of MOVED) {
      expect(Object.keys(entry), name).toContain(name);
      expect(all[name], name).toBe(entry[name]);
    }

    const files = readdirSync(DIR).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'));
    for (const file of files) {
      const text = readFileSync(join(DIR, file), 'utf8');
      expect(text, file).not.toMatch(/from\s+['"]zod['"]/);
      // A value import must stay inside this folder; `import type` is erased at build time.
      for (const m of text.matchAll(
        /^(?:import|export)\s+(?!type\s)[\s\S]*?\s+from\s+['"]([^'"]+)['"]/gm,
      )) {
        expect(m[1], `${file}: ${m[1]}`).toMatch(/^\.\/[^/]+\.js$/);
      }
    }
  });
});
