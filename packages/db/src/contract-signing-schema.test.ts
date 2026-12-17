// The SQL migration is the source of truth; this test keeps its table shape and safety hooks in step with Drizzle.
import { readFileSync } from 'node:fs';

import type { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import * as signingSchema from './schema/contract-signing.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
} from './testing/schema-shape.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0965_contract_signing.sql', import.meta.url),
  'utf8',
);

const tables = signingSchema as unknown as Record<string, PgTable>;
const DRIZZLE: Record<string, PgTable> = {
  contract_signature_requests: tables.contractSignatureRequests as PgTable,
  contract_signers: tables.contractSigners as PgTable,
  contract_signature_events: tables.contractSignatureEvents as PgTable,
};

describe('0965 contract signing schema', () => {
  const parsed = parseSql(SQL_TEXT, { detailed: false });

  it('every constraint of 0965 is in the Drizzle file', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(sortedTableShape(drizzleShape(table, { detailed: false }))).toEqual(
        sortedTableShape(parsed.get(name) ?? emptyTableShape()),
      );
    }
  });

  it('audit, redaction and the tenant rule are attached', () => {
    expect(SQL_TEXT).toContain("SELECT audit.attach('app.contract_signers', '{code_hash}',");
    expect([...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\./g)]).toHaveLength(3);
    expect([...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\./g)]).toHaveLength(3);
    const statements = SQL_TEXT.split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter(Boolean);
    expect(statements.slice(-3)).toEqual([
      "SELECT app.enable_tenant_rls('app.contract_signature_requests');",
      "SELECT app.enable_tenant_rls('app.contract_signers');",
      "SELECT app.enable_tenant_rls('app.contract_signature_events');",
    ]);
  });
});
