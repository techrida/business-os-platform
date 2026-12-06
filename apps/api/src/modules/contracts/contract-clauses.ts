// The pure rules of a contract's text (C14): the merge values frozen at creation, the clauses a template gives with
// them, whether an edit changed them, and the content hash stored at submit. No database, no clock.
import type {
  ContractClause,
  ContractMergedValues,
  ContractType,
  TemplateSnapshot,
} from '@bos/contracts';
import type { CustomerDateFormat, NumberSystem } from '@bos/locale';

export interface ContractMergeInput {
  contractNumber: string;
  title: string;
  contractType: ContractType;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  customer: { legalName: string; address: string; panVatNo: string | null };
  contact: { name: string; email: string | null } | null;
  issuer: {
    legalName: string;
    address: string;
    panVatNo: string | null;
    signatoryName: string | null;
    signatoryTitle: string | null;
  };
  /** Null for NDA, SLA and partnership. */
  quotation: {
    number: string;
    scope: string | null;
    paymentSchedule: string;
    paymentTerms: string;
    currency: 'NPR' | 'INR' | 'USD';
    total: string;
  } | null;
  numberSystem: NumberSystem;
  dateFormat: CustomerDateFormat;
}

/** One value for every key of MERGE_FIELDS.contract, plain text. */
export function contractMergeValues(_input: ContractMergeInput): ContractMergedValues {
  throw new Error('not implemented');
}

/** The clauses a template gives with these values: every shown block with a non-empty merged body, in order. */
export function clausesFromTemplate(
  _snapshot: TemplateSnapshot,
  _values: ContractMergedValues,
): ContractClause[] {
  throw new Error('not implemented');
}

/** Same keys, titles and bodies in the same order. */
export function clausesEqual(
  _a: readonly ContractClause[],
  _b: readonly ContractClause[],
): boolean {
  throw new Error('not implemented');
}

/** SHA-256 of JSON.stringify({ clauses, mergedValues }) with mergedValues' keys sorted. */
export function contentSha256Of(
  _clauses: readonly ContractClause[],
  _mergedValues: ContractMergedValues,
): Buffer {
  throw new Error('not implemented');
}
