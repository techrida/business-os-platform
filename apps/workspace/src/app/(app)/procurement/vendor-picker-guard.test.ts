import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = join(process.cwd(), 'src', 'app', '(app)', 'procurement');

function filesUnder(path: string): string[] {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const full = join(path, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

describe('procurement vendor picker reach', () => {
  it('searches through the approved-vendor picker and keeps listVendors behind the server lookup', () => {
    const rfq = readFileSync(join(APP, 'rfqs', '_components', 'rfq-form.tsx'), 'utf8');
    const order = readFileSync(join(APP, 'orders', '_components', 'order-actions.tsx'), 'utf8');
    expect(rfq).toContain('searchApprovedVendors');
    expect(order).toContain('searchApprovedVendors');

    const allowed = new Set(['rfqs/_lib/vendors.ts', 'vendor-search/route.ts']);
    const directCalls = filesUnder(APP)
      .filter((path) => !path.endsWith('.test.ts') && !path.endsWith('.test.tsx'))
      .filter((path) => readFileSync(path, 'utf8').includes('listVendors('))
      .map((path) => relative(APP, path).replaceAll('\\', '/'))
      .filter((path) => !allowed.has(path));
    expect(directCalls).toEqual([]);
  });
});
