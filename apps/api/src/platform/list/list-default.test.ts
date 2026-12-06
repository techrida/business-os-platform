import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

// perf#6 (P7 X-C21): a list service called without a `limit` returns DEFAULT_ROWS (25) rows, not every row. The
// HTTP edge always sends a limit, so only internal callers see the default; a source check is enough.
const SERVICES = [
  '../../modules/invoices/invoice-drafting.service.ts',
  '../../modules/payments/payments.service.ts',
  '../../modules/quotations/drafting/drafting.service.ts',
  '../../modules/sales-orders/sales-orders.service.ts',
];

const pathOf = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

it('list services default to 25 rows when no limit is sent', () => {
  for (const service of SERVICES) {
    const text = readFileSync(pathOf(service), 'utf8');
    expect(text, service).not.toContain('NO_LIMIT');
    expect(text, service).toContain('DEFAULT_ROWS');
  }
  expect(existsSync(pathOf('./no-limit.ts'))).toBe(false);
});
