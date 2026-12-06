// The posting engine's registries (P7 unit F06): each refuses a second entry for the same key, the loader registry
// serves only as-built event types, and the readers return what was registered in their stated order.
import { describe, expect, it } from 'vitest';

import { ExampleConfigRegistry, type ExampleConfigSource } from './example-config.registry';
import { PostingGateRegistry, type PostingGate } from './posting-gate.registry';
import { PostingLoaderRegistry, type PostingLoader } from './posting-loader.registry';
import { TieOutRegistry, type TieOutCheck, type TieOutKey } from './tie-out.registry';

/** The first Finance event type that is not as-built and has at least two components. */
const TEST_EVENT = 'finance.vendor_credit_note.posted';

const loader = (eventType: string): PostingLoader => ({
  eventTypes: [eventType],
  load: () => Promise.resolve(null),
});
const gate = (owner: PostingGate['owner']): PostingGate => ({
  owner,
  postsFrom: () => Promise.resolve('2026-05-01'),
});
const source = (table: string): ExampleConfigSource => ({
  table,
  area: 'chart',
  countExample: () => Promise.resolve(0),
  markReviewed: () => Promise.resolve(0),
});
const tieOut = (key: TieOutKey): TieOutCheck => ({
  key,
  label: `Check ${key}`,
  run: () => Promise.resolve({ left: '0.00', right: '0.00', explainedBy: null }),
});

describe('loader and gate registries refuse duplicates', () => {
  it('the loader registry serves as-built types once each', () => {
    const registry = new PostingLoaderRegistry();
    const invoices = loader('invoice_issued');
    registry.register(invoices);
    expect(() => registry.register(loader('invoice_issued'))).toThrow(
      'posting loader for "invoice_issued" is already registered',
    );
    expect(() => registry.register(loader(TEST_EVENT))).toThrow(
      `posting loader for "${TEST_EVENT}": not an as-built event type`,
    );
    expect(registry.loaderFor('invoice_issued')).toBe(invoices);
    expect(registry.loaderFor(TEST_EVENT)).toBeUndefined();
  });

  it('the gate registry holds one gate per owner', () => {
    const registry = new PostingGateRegistry();
    const supply = gate('supply');
    registry.register(supply);
    expect(() => registry.register(gate('supply'))).toThrow(
      'posting gate for "supply" is already registered',
    );
    expect(registry.gateFor('supply')).toBe(supply);
    expect(registry.gateFor('finance')).toBeUndefined();
  });
});
