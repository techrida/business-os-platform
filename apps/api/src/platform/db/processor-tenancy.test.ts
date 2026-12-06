import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Every BullMQ processor in apps/api/src runs its database work inside one tenant at a time: a sweep through
// TenantRunner.forEachTenant, a payload job through runWithTenantScope(payload.tenantId). A bare statement outside
// both is refused with tenant_scope_missing in the worker, so a processor file that enters neither fails here first.

const SELF = resolve(fileURLToPath(import.meta.url));
const SRC_DIR = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** Processors that touch no database. Add one only with the lead's yes. */
const NO_DATABASE_PROCESSORS: readonly string[] = ['platform/queue/system.processor.ts'];

/**
 * Processors whose services run the tenant loop themselves: processor file -> the files holding its forEachTenant
 * calls and its per-tenant entry (runInTenant, or runWithTenantScope for a payload job), each of which must have both.
 * Add one only with the lead's yes.
 */
const SCOPED_IN_SERVICE: Readonly<Record<string, readonly string[]>> = {
  'platform/alerts/alerts.processor.ts': ['platform/alerts/alert-rules.ts'],
  // Fan-out and deliver each sweep tenants in their own service (unit X-S04).
  'platform/webhooks/webhooks.processor.ts': [
    'platform/webhooks/webhooks.fanout.ts',
    'platform/webhooks/webhooks.drainer.ts',
  ],
  // One handler per document kind (X-C10): its sweep runs forEachTenant, its render-now runWithTenantScope.
  'platform/render/document-render.processor.ts': [
    'modules/invoices/render/invoice-render.sweeper.ts',
    'modules/procurement/orders/render/purchase-order-render.sweeper.ts',
    'modules/quotations/render/quotation-render.sweeper.ts',
  ],
};

function isTest(name: string): boolean {
  return /\.(test|spec)\.ts$/.test(name);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !isTest(name))
    .map((name) => resolve(join(dir, name)))
    .filter((file) => file !== SELF);
}

function count(src: string, pattern: RegExp): number {
  return src.match(pattern)?.length ?? 0;
}

interface ProcessorFile {
  path: string;
  processors: number;
  entries: number;
}

function processorFiles(): ProcessorFile[] {
  return sourceFiles(SRC_DIR)
    .map((file) => {
      const src = readFileSync(file, 'utf8');
      return {
        path: relative(SRC_DIR, file).split('\\').join('/'),
        processors: count(src, /@Processor\(/g),
        entries: count(src, /\b(?:forEachTenant|runWithTenantScope)\s*\(/g),
      };
    })
    .filter((f) => f.processors > 0);
}

describe('processor tenancy', () => {
  it('G8 every processor runs its work inside forEachTenant or runWithTenantScope', () => {
    const files = processorFiles();
    const paths = files.map((f) => f.path);
    const offenders = files
      .filter((f) => !NO_DATABASE_PROCESSORS.includes(f.path) && !(f.path in SCOPED_IN_SERVICE))
      .filter((f) => f.entries < f.processors)
      .map((f) => f.path);
    expect(offenders).toEqual([]);
    expect(files.length).toBeGreaterThanOrEqual(14);
    for (const entry of NO_DATABASE_PROCESSORS) expect(paths).toContain(entry);
    for (const [processor, services] of Object.entries(SCOPED_IN_SERVICE)) {
      expect(paths).toContain(processor);
      for (const service of services) {
        const src = readFileSync(join(SRC_DIR, service), 'utf8');
        expect(count(src, /\bforEachTenant\s*\(/g), service).toBeGreaterThan(0);
        expect(count(src, /\b(?:runInTenant|runWithTenantScope)\s*\(/g), service).toBeGreaterThan(
          0,
        );
      }
    }
  });
});
