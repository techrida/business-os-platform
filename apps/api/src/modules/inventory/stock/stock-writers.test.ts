import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// StockLedgerService is the single writer of the stock ledger (P7 unit S22): no other file may insert into, update or
// delete from stock_movements, stock_reservations, stock_batches, stock_balances or stock_item_costs, through
// Drizzle or raw SQL. Reads stay allowed. Tests are not scanned: fixtures may seed rows directly. The database
// triggers of 0736 write the balances and cost pools. If this fails, call StockLedgerService instead.

const SRC_DIR = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const WRITER = join(SRC_DIR, 'modules/inventory/stock/stock-ledger.service.ts');

/** `.insert(stockMovements` and the like, line breaks allowed (prettier splits long chains). */
const DRIZZLE_WRITE =
  /\.(?:insert|update|delete)\(\s*(?:stockMovements|stockReservations|stockBatches|stockBalances|stockItemCosts)\b/g;
/** `INSERT INTO app.stock_movements`, `UPDATE "app"."stock_balances"`, `DELETE FROM stock_batches`. */
const SQL_WRITE =
  /\b(?:insert\s+into|update|delete\s+from)\s+(?:"?app"?\s*\.\s*)?"?(?:stock_movements|stock_reservations|stock_batches|stock_balances|stock_item_costs)\b/gi;

function isTest(name: string): boolean {
  return /\.(test|spec)\.ts$/.test(name);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !isTest(name))
    .map((name) => resolve(join(dir, name)));
}

/** `file:line` of every stock table write. */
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

describe('only the stock ledger service writes the stock tables', () => {
  const files = sourceFiles(SRC_DIR);

  it('scans the real source tree, tests excluded', () => {
    // A wrong root would scan nothing and pass.
    expect(files).toContain(join(SRC_DIR, 'platform/db/tx.ts'));
    expect(files).toContain(WRITER);
    expect(files.some((file) => isTest(file))).toBe(false);
  });

  // Reads every file under src: longer than the 5 s default on a loaded machine.
  it('only the stock ledger service writes the stock tables', () => {
    expect(findWrites(files.filter((file) => file !== WRITER))).toEqual([]);
  }, 30_000);

  it('would catch an offender', () => {
    const offenders = [
      'tx.insert(stockMovements).values(row)',
      'tx\n  .update(\n    stockReservations,\n  )',
      'tx.delete(stockBatches)',
      'tx.update(stockBalances).set({})',
      'tx.insert(stockItemCosts)',
      'sql`INSERT INTO app.stock_movements (id) VALUES (${id})`',
      'UPDATE "app"."stock_balances" SET quantity = $1',
      'delete from stock_reservations where id = $1',
      'insert into stock_item_costs (id) values ($1)',
      'UPDATE app.stock_batches SET batch_no = $1',
    ];
    for (const sample of offenders) {
      expect(findWritesIn(sample), sample).toBeGreaterThan(0);
    }
    const fine = [
      'tx.select().from(stockMovements)',
      'tx.select().from(stockBalances)',
      'tx.insert(stockMovementsArchive)',
      'SELECT * FROM app.stock_balances',
    ];
    for (const sample of fine) {
      expect(findWritesIn(sample), sample).toBe(0);
    }
  });
});
