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

describe('example config and tie-out registries', () => {
  it('example config sources keep their order and refuse a repeat', () => {
    const registry = new ExampleConfigRegistry();
    registry.register(source('gl_accounts'));
    registry.register(source('posting_rule_sets'));
    expect(() => registry.register(source('gl_accounts'))).toThrow(
      'example config source "gl_accounts" is already registered',
    );
    expect(registry.sources().map((s) => s.table)).toEqual(['gl_accounts', 'posting_rule_sets']);
  });

  it('tie-outs come back in key order', () => {
    const registry = new TieOutRegistry();
    for (const key of ['T10', 'T2', 'T1'] as const) registry.register(tieOut(key));
    expect(registry.checks().map((c) => c.key)).toEqual(['T1', 'T2', 'T10']);
    expect(registry.get('T2')?.label).toBe('Check T2');
    expect(registry.get('T3')).toBeUndefined();
    expect(() => registry.register(tieOut('T2'))).toThrow('tie-out "T2" is already registered');
  });
});
