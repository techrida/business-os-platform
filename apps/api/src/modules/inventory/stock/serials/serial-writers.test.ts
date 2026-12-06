import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// SerialRegisterService is the single writer of the serial register (P7 unit S24): no other file may insert into,
// update or delete from stock_serials, stock_serial_events or stock_movement_serials, through Drizzle or raw SQL.
// Reads stay allowed. Tests and cross-tenant builders (*.cross-tenant.ts, loaded only by the cross-tenant e2e suite)
// are not scanned: fixtures may seed rows directly. If this fails, go through
// StockLedgerService, which calls the register.

const SRC_DIR = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const WRITER = join(SRC_DIR, 'modules/inventory/stock/serials/serial-register.service.ts');

/** `.insert(stockSerials` and the like, line breaks allowed (prettier splits long chains). */
const DRIZZLE_WRITE =
  /\.(?:insert|update|delete)\(\s*(?:stockSerials|stockSerialEvents|stockMovementSerials)\b/g;
/** `INSERT INTO app.stock_serials`, `UPDATE "app"."stock_serials"`, `DELETE FROM stock_serial_events`. */
const SQL_WRITE =
  /\b(?:insert\s+into|update|delete\s+from)\s+(?:"?app"?\s*\.\s*)?"?(?:stock_serials|stock_serial_events|stock_movement_serials)\b/gi;

function isTest(name: string): boolean {
  return /\.(test|spec|cross-tenant)\.ts$/.test(name);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !isTest(name))
    .map((name) => resolve(join(dir, name)));
}

/** `file:line` of every serial table write. */
function findWrites(files: readonly string[]): string[] {
  const hits: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const pattern of [DRIZZLE_WRITE, SQL_WRITE]) {
      for (const match of text.matchAll(pattern)) {
        const line = text.slice(0, match.index).split('\n').length;
        hits.push(`${relative(SRC_DIR, file).replaceAll('\\', '/')}:${line}`);
      }
    }
  }
  return hits;
}

function findWritesIn(text: string): number {
  return [...text.matchAll(DRIZZLE_WRITE), ...text.matchAll(SQL_WRITE)].length;
}

describe('only the serial register writes the serial tables', () => {
  const files = sourceFiles(SRC_DIR);

  it('scans the real source tree, tests excluded', () => {
    // A wrong root would scan nothing and pass.
    expect(files).toContain(join(SRC_DIR, 'platform/db/tx.ts'));
    expect(files).toContain(WRITER);
    expect(files.some((file) => isTest(file))).toBe(false);
  });

  // Reads every file under src: longer than the 5 s default on a loaded machine.
  it('only the serial register writes the serial tables', () => {
    expect(findWrites(files.filter((file) => file !== WRITER))).toEqual([]);
  }, 30_000);

  it('would catch an offender', () => {
    const offenders = [
      'tx.insert(stockSerials).values(row)',
      'tx\n  .update(\n    stockSerials,\n  )',
      'tx.delete(stockSerialEvents)',
      'tx.insert(stockMovementSerials)',
      'sql`INSERT INTO app.stock_serials (id) VALUES (${id})`',
      'UPDATE "app"."stock_serials" SET status = $1',
      'delete from stock_serial_events where id = $1',
      'insert into stock_movement_serials (id) values ($1)',
    ];
    for (const sample of offenders) {
      expect(findWritesIn(sample), sample).toBeGreaterThan(0);
    }
    const fine = [
      'tx.select().from(stockSerials)',
      'tx.select().from(stockSerialEvents)',
      'tx.insert(stockSerialsArchive)',
      'SELECT * FROM app.stock_serials',
    ];
    for (const sample of fine) {
      expect(findWritesIn(sample), sample).toBe(0);
    }
  });
});
