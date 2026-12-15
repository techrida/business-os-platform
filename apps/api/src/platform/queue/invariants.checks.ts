import type { DbTransaction } from '../db/db.module';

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
  _tx: DbTransaction,
  _tenantId: string,
): Promise<InvariantFinding | null> {
  throw new Error('not implemented');
}

export async function readAllocationCapBreaks(
  _tx: DbTransaction,
  _tenantId: string,
): Promise<InvariantFinding | null> {
  throw new Error('not implemented');
}

/** Clean versions of documents that are not removed: the files that must exist. */
export async function readKeptCleanVersions(
  _tx: DbTransaction,
  _tenantId: string,
): Promise<{ id: string; storageKey: string }[]> {
  throw new Error('not implemented');
}

/** Of `versionIds`, the ones that are still clean and whose document is still not removed. */
export async function stillKeptClean(
  _tx: DbTransaction,
  _tenantId: string,
  _versionIds: readonly string[],
): Promise<string[]> {
  throw new Error('not implemented');
}

/** Of `names`, the ones that are the id of a version of this tenant (any status). */
export async function knownVersionIds(
  _tx: DbTransaction,
  _tenantId: string,
  _names: readonly string[],
): Promise<Set<string>> {
  throw new Error('not implemented');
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
