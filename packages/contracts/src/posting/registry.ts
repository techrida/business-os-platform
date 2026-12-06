// The posting event registry (P7 unit F01): every event type any lane may send to recordPosting, merged from one
// file per lane. A lane adds an event by adding one entry to its own events-<lane>.ts; no migration is needed.
import { FINANCE_POSTING_EVENTS } from './events-finance.js';
import { PEOPLE_POSTING_EVENTS } from './events-people.js';
import { SUPPLY_POSTING_EVENTS } from './events-supply.js';

export interface PostingEventType {
  eventType: string;
  owner: 'finance' | 'supply' | 'people' | 'commercial';
  sourceTypes: readonly string[];
  components: readonly { key: string; meaning: string; required: boolean }[];
  /** The event type that undoes it. */
  reversedBy?: string;
}

// events-people.ts (unit H01) declares its array without importing this file. These typed constants are where the
// three lane arrays get the PostingEventType shape: a wrong field in any lane's file fails typecheck here.
const FINANCE: readonly PostingEventType[] = FINANCE_POSTING_EVENTS;
const SUPPLY: readonly PostingEventType[] = SUPPLY_POSTING_EVENTS;
const PEOPLE: readonly PostingEventType[] = PEOPLE_POSTING_EVENTS;

export const POSTING_EVENT_TYPES: readonly PostingEventType[] = [...FINANCE, ...SUPPLY, ...PEOPLE];

const BY_TYPE: ReadonlyMap<string, PostingEventType> = new Map(
  POSTING_EVENT_TYPES.map((entry) => [entry.eventType, entry]),
);

export function postingEventType(eventType: string): PostingEventType | undefined {
  return BY_TYPE.get(eventType);
}

/** The ten names of POSTING_EVENTS (apps/api/src/modules/ledger/posting-events.ts), written by recordEvent. */
export const AS_BUILT_POSTING_EVENT_TYPES = [
  'invoice_issued',
  'debit_note_issued',
  'credit_note_issued',
  'payment_verified',
  'payment_reversed',
  'allocation',
  'allocation_reversed',
  'vendor_bill_posted',
  'vendor_payment_made',
  'vendor_debit_note_issued',
] as const;
