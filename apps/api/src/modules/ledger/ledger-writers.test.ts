import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// LedgerService is the single writer of the AR/AP subledger (P3 plan, U0-B): no file outside modules/ledger may
// insert into, update or delete from open_items, open_item_allocations or posting_events, through Drizzle or raw
// SQL. Reads (open_item_balances, joins) stay allowed. Tests are not scanned: fixtures may seed rows directly.
// If this fails, call LedgerService (openItem, allocate, reverseAllocation, recordEvent) instead.
// The period, books and sign-off tables of P7 unit F01 may be written only under modules/ledger and modules/gl.
// journals and journal_lines (P7 unit F03) are written only by the posting engine in modules/gl/engine; if the
// second block fails, call the posting engine instead.

const SRC_DIR = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const LEDGER_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)));

/** `.insert(openItems` and the like, line breaks allowed (prettier splits long chains). */
const DRIZZLE_WRITE =
  /\.(?:insert|update|delete)\(\s*(?:openItems|openItemAllocations|postingEvents)\b/g;
/** `INSERT INTO app.open_items`, `UPDATE "app"."posting_events"`, `DELETE FROM open_item_allocations`. */
const SQL_WRITE =
  /\b(?:insert\s+into|update|delete\s+from)\s+(?:"?app"?\s*\.\s*)?"?(?:open_items|open_item_allocations|posting_events)\b/gi;

/** The period, books and sign-off tables (P7 unit F01) are written only under modules/ledger and modules/gl. */
const GL_DIR = resolve(join(SRC_DIR, 'modules/gl'));
const BOOKS_DRIZZLE_WRITE =
  /\.(?:insert|update|delete)\(\s*(?:fiscalYears|fiscalPeriods|glBooks|adviserSignoffs)\b/g;
const BOOKS_SQL_WRITE =
  /\b(?:insert\s+into|update|delete\s+from)\s+(?:"?app"?\s*\.\s*)?"?(?:fiscal_years|fiscal_periods|gl_books|adviser_signoffs)\b/gi;

/** The posting engine (modules/gl/engine) is the single writer of journals and journal_lines. */
const GL_ENGINE_DIR = resolve(join(SRC_DIR, 'modules/gl/engine'));
const JOURNAL_DRIZZLE_WRITE = /\.(?:insert|update|delete)\(\s*(?:journals|journalLines)\b/g;
const JOURNAL_SQL_WRITE =
  /\b(?:insert\s+into|update|delete\s+from)\s+(?:"?app"?\s*\.\s*)?"?(?:journals|journal_lines)\b/gi;

function isTest(name: string): boolean {
  // Cross-tenant builders, test/harness modules and this named payroll fixture are test support, not production writers.
  const normalized = name.replaceAll('\\', '/');
  return (
    /\.(test|spec)\.ts$/.test(normalized) ||
    /(?:^|\/)test\/harness\.ts$/.test(normalized) ||
    /(?:^|\/)testing\/cross-tenant\/[^/]+\.cross-tenant\.ts$/.test(normalized) ||
    /(?:^|\/)modules\/payroll\/outputs\/payroll-outputs\.fixture\.ts$/.test(normalized)
  );
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !isTest(name))
    .map((name) => resolve(join(dir, name)));
}

function isLedgerFile(file: string): boolean {
  return file.startsWith(LEDGER_DIR + sep);
}

function isGlFile(file: string): boolean {
  return file.startsWith(GL_DIR + sep);
}

function isGlEngineFile(file: string): boolean {
  return file.startsWith(GL_ENGINE_DIR + sep);
}

/** `file:line` of every ledger write. */
function findWrites(
  files: readonly string[],
  patterns: readonly RegExp[] = [DRIZZLE_WRITE, SQL_WRITE],
): string[] {
  const hits: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const line = text.slice(0, match.index).split('\n').length;
        hits.push(`${relative(SRC_DIR, file).replaceAll('\\', '/')}:${line}`);
      }
    }
  }
  return hits;
}

describe('only modules/ledger writes the subledger tables', () => {
  const files = sourceFiles(SRC_DIR);

  it('scans the real source tree, tests excluded', () => {
    // A wrong root would scan nothing and pass.
    expect(files).toContain(join(SRC_DIR, 'platform/db/tx.ts'));
    expect(files).toContain(join(LEDGER_DIR, 'ledger.service.ts'));
    expect(files.some((file) => isTest(file))).toBe(false);
    expect(files).not.toContain(join(SRC_DIR, 'testing/cross-tenant/payouts.cross-tenant.ts'));
    expect(isTest('modules/payables/payouts.cross-tenant.ts')).toBe(false);
  });

  // Reads every file under src: longer than the 5 s default on a loaded machine.
  it('has no write to open_items, open_item_allocations or posting_events outside modules/ledger', () => {
    expect(findWrites(files.filter((file) => !isLedgerFile(file)))).toEqual([]);
  }, 30_000);

  it('sees the writes LedgerService makes (the patterns match real code)', () => {
    expect(findWrites([join(LEDGER_DIR, 'ledger.service.ts')]).length).toBeGreaterThanOrEqual(3);
  });

  it('would catch an offender', () => {
    const offenders = [
      'tx.insert(openItems).values(row)',
      'tx\n  .insert(\n    openItemAllocations,\n  )',
      'tx.update(postingEvents).set({})',
      'tx.delete(openItems)',
      'sql`INSERT INTO app.open_items (id) VALUES (${id})`',
      'UPDATE "app"."posting_events" SET payload = $1',
      'delete from open_item_allocations where id = $1',
    ];
    for (const sample of offenders) {
      expect(findWritesIn(sample), sample).toBeGreaterThan(0);
    }
    const fine = [
      'tx.select().from(openItems)',
      'tx.select().from(openItemBalances)',
      'tx.insert(openItemsArchive)',
      'SELECT * FROM app.open_item_balances',
    ];
    for (const sample of fine) {
      expect(findWritesIn(sample), sample).toBe(0);
    }
  });
});

function findWritesIn(text: string): number {
  return [...text.matchAll(DRIZZLE_WRITE), ...text.matchAll(SQL_WRITE)].length;
}

describe('only modules/gl/engine writes journals and journal_lines', () => {
  const files = sourceFiles(SRC_DIR);

  it('has no write to journals or journal_lines outside modules/gl/engine', () => {
    expect(
      findWrites(
        files.filter((file) => !isGlEngineFile(file)),
        [JOURNAL_DRIZZLE_WRITE, JOURNAL_SQL_WRITE],
      ),
    ).toEqual([]);
  }, 30_000);

  it('would catch a journal offender', () => {
    const offenders = [
      'tx.insert(journals).values(row)',
      'tx\n  .insert(\n    journalLines,\n  )',
      'tx.update(journals).set({})',
      'tx.delete(journalLines)',
      'sql`INSERT INTO app.journal_lines (id) VALUES (${id})`',
      'UPDATE "app"."journals" SET memo = $1',
      'delete from journal_lines where id = $1',
    ];
    for (const sample of offenders) {
      expect(findJournalWritesIn(sample), sample).toBeGreaterThan(0);
    }
    const fine = [
      'tx.select().from(journals)',
      'tx.insert(manualJournals)',
      'tx.insert(manualJournalLines)',
      'tx.insert(journalsArchive)',
      'INSERT INTO app.manual_journals (id) VALUES ($1)',
      'SELECT * FROM app.journal_lines',
    ];
    for (const sample of fine) {
      expect(findJournalWritesIn(sample), sample).toBe(0);
    }
  });
});

function findJournalWritesIn(text: string): number {
  return [...text.matchAll(JOURNAL_DRIZZLE_WRITE), ...text.matchAll(JOURNAL_SQL_WRITE)].length;
}

describe('only modules/ledger and modules/gl write the period, books and sign-off tables', () => {
  const files = sourceFiles(SRC_DIR);

  it('has no write to the period, books and sign-off tables outside modules/ledger and modules/gl', () => {
    expect(
      findWrites(
        files.filter((f) => !isLedgerFile(f) && !isGlFile(f)),
        [BOOKS_DRIZZLE_WRITE, BOOKS_SQL_WRITE],
      ),
    ).toEqual([]);
  });

  it('would catch a books table offender', () => {
    const offenders = [
      'tx.insert(fiscalPeriods).values(row)',
      'tx\n  .update(\n    glBooks,\n  )',
      'tx.delete(adviserSignoffs)',
      'tx.insert(fiscalYears)',
      'sql`UPDATE app.gl_books SET state = ${s}`',
      'INSERT INTO "app"."fiscal_periods" (id) VALUES ($1)',
      'delete from adviser_signoffs where id = $1',
    ];
    for (const sample of offenders) {
      expect(findBooksWritesIn(sample), sample).toBeGreaterThan(0);
    }
    const fine = [
      'tx.select().from(glBooks)',
      'tx.insert(glBooksArchive)',
      'SELECT * FROM app.fiscal_periods',
    ];
    for (const sample of fine) {
      expect(findBooksWritesIn(sample), sample).toBe(0);
    }
  });
});

function findBooksWritesIn(text: string): number {
  return [...text.matchAll(BOOKS_DRIZZLE_WRITE), ...text.matchAll(BOOKS_SQL_WRITE)].length;
}
