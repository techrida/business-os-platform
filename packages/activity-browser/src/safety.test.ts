import { describe, expect, it } from 'vitest';

import {
  isExcludedActivityPath,
  resolveActivityRoute,
} from './navigation.js';
import {
  parseLeaseResponse,
  parseReceipt,
  sanitizeEventDraft,
  sanitizePolicy,
} from './safety.js';

const ALIAS = '11111111-1111-4111-8111-111111111111';
const ACTION = '22222222-2222-4222-8222-222222222222';
const BATCH = '33333333-3333-4333-8333-333333333333';

describe('event safety before queue', () => {
  it('allowlists detail keys and secret-scrubs values', () => {
    const result = sanitizeEventDraft({
      route: 'ws.leads.new',
      kind: 'form',
      stage: 'change',
      action: ACTION,
      control: 'ws.leads.new.company',
      detail: {
        field: 'companyName',
        choice: 'select_customer',
        password: 'hunter2',
        'lead.title': 'Bearer abcdefghijklmnop',
        unknownKey: 'abc',
        count: 2,
      },
    });
    expect(result.draft).not.toBeNull();
    expect(result.draft?.detail).toEqual({
      field: 'companyName',
      choice: 'select_customer',
      count: 2,
    });
    expect(result.draft?.detail).not.toHaveProperty('password');
    expect(result.draft?.detail).not.toHaveProperty('lead.title');
    expect(result.scrubbed).toBeGreaterThanOrEqual(2);
    expect(result.dropped).toBeGreaterThanOrEqual(3);
  });

  it('rejects secret-shaped route, control, stage, and identifiers before queueing', () => {
    const base = {
      route: 'ws.leads.new',
      kind: 'control' as const,
      stage: 'activate',
      action: ACTION,
      detail: {},
    };
    expect(
      sanitizeEventDraft({ ...base, route: 'Bearer abcdefghijklmnopqrstuvwx' }).draft,
    ).toBeNull();
    expect(
      sanitizeEventDraft({ ...base, stage: 'Bearer abcdefghijklmnopqrstuvwx' }).draft,
    ).toBeNull();
    expect(
      sanitizeEventDraft({ ...base, control: 'sk-abcdefghijklmnopqrstuvwx' }).draft,
    ).toBeNull();
    expect(sanitizeEventDraft({ ...base, action: 'not-a-uuid' }).draft).toBeNull();
    expect(
      sanitizeEventDraft({ ...base, action: 'eyJabcdefghij.abcdefghij.abcdefghij' }).scrubbed,
    ).toBeGreaterThanOrEqual(0);
    expect(sanitizeEventDraft({ ...base, action: 'eyJabcdefghij.abcdefghij.abcdefghij' }).draft).toBeNull();
    expect(sanitizeEventDraft({ ...base, source: 'mystery' as never }).draft).toBeNull();
  });

  it('enforces kind/stage allowlist and 768-byte event cap', () => {
    expect(
      sanitizeEventDraft({
        route: 'ws.leads.new',
        kind: 'form',
        stage: 'activate',
        detail: {},
      }).draft,
    ).toBeNull();
    const manyFields = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => ['field', `field_${i}_${'x'.repeat(40)}`]),
    );
    const capped = sanitizeEventDraft({
      route: 'ws.leads.new',
      kind: 'form',
      stage: 'change',
      detail: manyFields,
    });
    expect(
      capped.draft === null ||
        new TextEncoder().encode(JSON.stringify(capped.draft)).byteLength <= 768,
    ).toBe(true);
  });
});

describe('policy and receipt safety', () => {
  it('sanitizes untrusted policy and fails closed on invalid fields', () => {
    expect(
      sanitizePolicy({
        mode: 'structured',
        policy: 2,
        leaseUntilMs: 1000,
        expiresAtMs: 5000,
        sessionAlias: ALIAS,
        build: 'v1.2.3',
        surface: 'workspace',
      }),
    ).toEqual({
      mode: 'structured',
      policy: 2,
      leaseUntilMs: 1000,
      expiresAtMs: 5000,
      sessionAlias: ALIAS,
      build: 'v1.2.3',
      surface: 'workspace',
    });
    expect(sanitizePolicy({ mode: 'off' })).toBeNull();
    expect(
      sanitizePolicy({
        mode: 'structured',
        policy: 1,
        leaseUntilMs: 1000,
        expiresAtMs: 5000,
        sessionAlias: 'Bearer secret',
        build: 'v1',
        surface: 'workspace',
      }),
    ).toBeNull();
    const scrubbedBuild = sanitizePolicy({
      mode: 'structured',
      policy: 1,
      leaseUntilMs: 1000,
      expiresAtMs: 5000,
      sessionAlias: ALIAS,
      build: 'Bearer abcdefghijklmnop',
      surface: 'workspace',
    });
    expect(scrubbedBuild?.build).toBe('unknown');
    const lease = parseLeaseResponse(
      {
        mode: 'structured',
        policy: 3,
        leaseUntilMs: 1000,
        expiresAtMs: 5000,
        sessionAlias: ALIAS,
        build: 'v2',
      },
      'portal',
    );
    expect(lease.policy?.surface).toBe('portal');
    expect(
      parseLeaseResponse(
        { mode: 'structured', policy: 3, leaseUntilMs: 1000, expiresAtMs: 5000, sessionAlias: 'bad' },
        'portal',
      ),
    ).toEqual({ mode: 'off', policy: null });
  });

  it('validates receipt batch and never exceeds expiry or the 60s cap', () => {
    const now = 10_000;
    expect(parseReceipt({ batch: BATCH, leaseUntilMs: 20_000, policy: 1 }, BATCH, 15_000, now)).toEqual({
      leaseUntilMs: 15_000,
      policy: 1,
    });
    expect(
      parseReceipt({ batch: '44444444-4444-4444-8444-444444444444', leaseUntilMs: 20_000, policy: 1 }, BATCH, 80_000, now),
    ).toEqual({ leaseUntilMs: null, policy: null });
    expect(
      parseReceipt({ batch: BATCH, leaseUntilMs: 99_999_999, policy: 1 }, BATCH, 80_000, now),
    ).toEqual({ leaseUntilMs: 70_000, policy: 1 });
  });
});

describe('route resolution and exclusions', () => {
  it('suppresses excluded paths, maps known routes, and collapses unknown paths', () => {
    expect(isExcludedActivityPath('workspace', '/settings/telemetry')).toBe(true);
    expect(resolveActivityRoute('workspace', '/settings/telemetry')).toEqual({
      excluded: true,
      route: null,
    });
    expect(isExcludedActivityPath('portal', '/vendor/telemetry/activity')).toBe(true);
    expect(isExcludedActivityPath('portal', '/telemetry')).toBe(true);
    expect(resolveActivityRoute('workspace', '/leads/new')).toEqual({
      excluded: false,
      route: 'ws.leads.new',
    });
    expect(resolveActivityRoute('portal', '/projects')).toEqual({
      excluded: false,
      route: 'pt.projects',
    });
    expect(resolveActivityRoute('workspace', '/not-a-real-route')).toEqual({
      excluded: false,
      route: 'unmapped',
    });
  });
});
