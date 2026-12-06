// The pure rules of a contract's text (C14): the merge values frozen at creation, the clauses a template gives with
// them, whether an edit changed them, and the content hash stored at submit. No database, no clock.
import { createHash } from "node:crypto";

import {
  type ContractClause,
  type ContractMergedValues,
  type ContractType,
  MERGE_FIELDS,
  renderMerge,
  type TemplateSnapshot,
} from "@bos/contracts";
import {
  amountInWords,
  bsLongOfDay,
  type CustomerDateFormat,
  DEFAULT_NUMBER_SYSTEMS,
  formatCustomerDate,
  formatMoney,
  type NumberSystem,
} from "@bos/locale";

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
    currency: "NPR" | "INR" | "USD";
    total: string;
  } | null;
  numberSystem: NumberSystem;
  dateFormat: CustomerDateFormat;
}

/** The words a contract type prints as (merge field `contract.type`). */
export const CONTRACT_TYPE_LABELS: Readonly<Record<ContractType, string>> = {
  fixed_price: "Fixed price",
  time_material: "Time and materials",
  retainer_amc: "Retainer or AMC",
  subscription: "Subscription",
  hardware_sale: "Hardware sale",
  nda: "Non-disclosure agreement",
  sla: "Service level agreement",
  partnership: "Partnership",
};

const adOf = (day: string | null, format: CustomerDateFormat) =>
  day === null ? "" : formatCustomerDate(day, format);
const bsOf = (day: string | null) =>
  day === null ? "" : (bsLongOfDay(day) ?? "");

/** One value for every key of MERGE_FIELDS.contract, plain text. */
export function contractMergeValues(
  input: ContractMergeInput,
): ContractMergedValues {
  const q = input.quotation;
  const values: Record<string, string> = {
    "customer.legal_name": input.customer.legalName,
    "customer.address": input.customer.address,
    "customer.tax_number": input.customer.panVatNo ?? "",
    "contact.name": input.contact?.name ?? "",
    "contact.email": input.contact?.email ?? "",
    "issuer.legal_name": input.issuer.legalName,
    "issuer.address": input.issuer.address,
    "issuer.tax_number": input.issuer.panVatNo ?? "",
    "issuer.signatory_name": input.issuer.signatoryName ?? "",
    "issuer.signatory_title": input.issuer.signatoryTitle ?? "",
    "contract.number": input.contractNumber,
    "contract.title": input.title,
    "contract.type": CONTRACT_TYPE_LABELS[input.contractType],
    "contract.effective_from_ad": adOf(input.effectiveFrom, input.dateFormat),
    "contract.effective_from_bs": bsOf(input.effectiveFrom),
    "contract.effective_to_ad": adOf(input.effectiveTo, input.dateFormat),
    "contract.effective_to_bs": bsOf(input.effectiveTo),
    "contract.amount":
      q === null
        ? ""
        : formatMoney(q.total, q.currency, {
            numberSystems: {
              ...DEFAULT_NUMBER_SYSTEMS,
              [q.currency]: input.numberSystem,
            },
          }),
    "contract.amount_in_words":
      q === null ? "" : amountInWords(q.total, q.currency, input.numberSystem),
    "contract.currency": q?.currency ?? "",
    "quotation.number": q?.number ?? "",
    "quotation.scope": q?.scope ?? "",
    "quotation.payment_schedule": q?.paymentSchedule ?? "",
    "quotation.payment_terms": q?.paymentTerms ?? "",
  };
  // Exactly the contract fields, in the catalogue's order.
  return Object.fromEntries(
    MERGE_FIELDS.contract.map((key) => [key, values[key] ?? ""]),
  );
}

/** The clauses a template gives with these values: every shown block with a non-empty merged body, in order. */
export function clausesFromTemplate(
  snapshot: TemplateSnapshot,
  values: ContractMergedValues,
): ContractClause[] {
  const clauses: ContractClause[] = [];
  for (const block of snapshot.blocks) {
    if (!block.shown) continue;
    const body = renderMerge(block.body, values);
    if (body.trim() === "") continue;
    clauses.push({
      key: block.key,
      title: block.title.trim() === "" ? block.key : block.title,
      body,
    });
  }
  return clauses;
}

/** Same keys, titles and bodies in the same order. */
export function clausesEqual(
  a: readonly ContractClause[],
  b: readonly ContractClause[],
): boolean {
  return (
    a.length === b.length &&
    a.every((c, i) => {
      const d = b[i];
      return (
        d !== undefined &&
        c.key === d.key &&
        c.title === d.title &&
        c.body === d.body
      );
    })
  );
}

/** SHA-256 of JSON.stringify({ clauses, mergedValues }) with mergedValues' keys sorted. */
export function contentSha256Of(
  clauses: readonly ContractClause[],
  mergedValues: ContractMergedValues,
): Buffer {
  const sortedValues = Object.fromEntries(
    Object.entries(mergedValues).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    ),
  );
  return createHash("sha256")
    .update(JSON.stringify({ clauses, mergedValues: sortedValues }))
    .digest();
}
