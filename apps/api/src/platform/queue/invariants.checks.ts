import type { DbTransaction } from '../db/db.module';
import { sql } from 'drizzle-orm';

import { INVARIANTS_SAMPLE_MAX } from './queue.constants';

export const INVARIANT_CHECKS = [
  'numbering.gap',
  'allocation.cap',
  'audit.chain',
  'files.missing',
  'files.stray',
] as const;
export type InvariantCheck = (typeof INVARIANT_CHECKS)[number];

/** One broken invariant of one tenant. Holds ids, keys, counts: never record contents. */
export interface InvariantFinding {
  check: InvariantCheck;
  /** How many rows or files break it. */
  count: number;
  /** Words that make the message precise, see invariantMessage. */
  detail: string;
}

/** Series key -> invoices.kind. Only these series store their counter on the document (seq, fiscal_year). */
export const NUMBERED_INVOICE_SERIES = {
  INV: 'tax_invoice',
  PI: 'proforma',
  CN: 'credit_note',
  DN: 'debit_note',
} as const;

export async function readNumberingGaps(
  tx: DbTransaction,
  tenantId: string,
): Promise<InvariantFinding | null> {
  const result = await tx.execute<{
    key: string;
    fiscal_year: string;
    issued: string;
    found: string;
    max_seq: string;
  }>(sql`
    SELECT s.key, s.fiscal_year,
           (s.next_value - 1)::text AS issued,
           count(i.id)::text AS found,
           coalesce(max(i.seq), 0)::text AS max_seq
      FROM app.number_series s
      LEFT JOIN app.invoices i
        ON i.tenant_id = s.tenant_id
       AND i.organization_id = s.organization_id
       AND i.fiscal_year = s.fiscal_year
       AND i.seq IS NOT NULL
       AND i.kind = CASE s.key WHEN 'INV' THEN 'tax_invoice' WHEN 'PI' THEN 'proforma'
                               WHEN 'CN' THEN 'credit_note' WHEN 'DN' THEN 'debit_note' END
     WHERE s.tenant_id = ${tenantId}::uuid AND s.key IN ('INV', 'PI', 'CN', 'DN')
     GROUP BY s.id, s.key, s.fiscal_year, s.next_value
    HAVING count(i.id) <> s.next_value - 1 OR coalesce(max(i.seq), 0) <> s.next_value - 1
     ORDER BY s.key, s.fiscal_year
     LIMIT ${INVARIANTS_SAMPLE_MAX}
  `);
  const rows = result.rows;
  const first = rows[0];
  if (!first) return null;
  return {
    check: 'numbering.gap',
    count: rows.length,
    detail: `${first.key} ${first.fiscal_year}: ${first.issued} numbers issued, ${first.found} documents carry one`,
  };
}

export async function readAllocationCapBreaks(
  tx: DbTransaction,
  tenantId: string,
): Promise<InvariantFinding | null> {
  const result = await tx.execute<{ id: string; total: string }>(sql`
    SELECT open_item_id::text AS id, count(*) OVER ()::text AS total
      FROM app.open_item_balances
     WHERE tenant_id = ${tenantId}::uuid AND (allocated_amount < 0 OR allocated_amount > amount)
     ORDER BY open_item_id
     LIMIT ${INVARIANTS_SAMPLE_MAX}
  `);
  const first = result.rows[0];
  if (!first) return null;
  return { check: 'allocation.cap', count: Number(first.total), detail: first.id };
}

/** Clean versions of documents that are not removed: the files that must exist. */
export async function readKeptCleanVersions(
  tx: DbTransaction,
  tenantId: string,
): Promise<{ id: string; storageKey: string }[]> {
  const result = await tx.execute<{ id: string; storage_key: string }>(sql`
    SELECT v.id::text AS id, v.storage_key
      FROM app.document_versions v
      JOIN app.documents d
        ON d.tenant_id = v.tenant_id AND d.id = v.document_id
     WHERE v.tenant_id = ${tenantId}::uuid AND v.status = 'clean' AND d.removed_at IS NULL
     ORDER BY v.id
  `);
  return result.rows.map((row) => ({ id: row.id, storageKey: row.storage_key }));
}

/** Of `versionIds`, the ones that are still clean and whose document is still not removed. */
export async function stillKeptClean(
  tx: DbTransaction,
  tenantId: string,
  versionIds: readonly string[],
): Promise<string[]> {
  if (versionIds.length === 0) return [];
  const result = await tx.execute<{ id: string }>(sql`
    SELECT v.id::text AS id
      FROM app.document_versions v
      JOIN app.documents d
        ON d.tenant_id = v.tenant_id AND d.id = v.document_id
     WHERE v.tenant_id = ${tenantId}::uuid
       AND v.status = 'clean'
       AND d.removed_at IS NULL
       AND v.id = ANY(${sql.param([...versionIds])}::uuid[])
     ORDER BY v.id
  `);
  return result.rows.map((row) => row.id);
}

/** Of `names`, the ones that are the id of a version of this tenant (any status). */
export async function knownVersionIds(
  tx: DbTransaction,
  tenantId: string,
  names: readonly string[],
): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  const result = await tx.execute<{ id: string }>(sql`
    SELECT id::text AS id
      FROM app.document_versions
     WHERE tenant_id = ${tenantId}::uuid
       AND id::text = ANY(${sql.param([...names])}::text[])
  `);
  return new Set(result.rows.map((row) => row.id));
}

/** The alert sentence for a finding. Pure. */
export function invariantMessage(finding: InvariantFinding): string {
  switch (finding.check) {
    case 'numbering.gap':
      return `Numbering check failed: ${finding.count} number series do not match their documents. First: ${finding.detail}.`;
    case 'allocation.cap':
      return `Allocation check failed: ${finding.count} open items are allocated beyond their amount or below zero. First open item ${finding.detail}.`;
    case 'audit.chain':
      return `Audit chain check failed: ${finding.detail}.`;
    case 'files.missing':
      return `File check failed: ${finding.count} clean files are missing from the file store. First version ${finding.detail}.`;
    case 'files.stray':
      return `File check failed: ${finding.count} stored files belong to no document version. First file ${finding.detail}.`;
  }
}

/** The alert sentence when a check threw. Pure. */
export function checkErrorMessage(check: InvariantCheck, error: unknown): string {
  const name = error instanceof Error ? error.name : 'unknown error';
  return `Nightly check ${check} could not run: ${name}.`;
}
