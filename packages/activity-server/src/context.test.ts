import { describe, expect, it } from 'vitest';

import {
  __resetTraceCacheForTests,
  childTrace,
  childTraceContext,
  createTrace,
  currentRequestId,
  currentTraceparent,
  formatServerTiming,
  formatTraceparent,
  getRequestContext,
  isValidRequestId,
  isValidTraceparent,
  newSpanId,
  newTraceId,
  normalizeRequestId,
  parseServerTiming,
  parseTraceparent,
  runWithRequestContext,
  traceForRequest,
} from './context.js';

const HEX32 = '0123456789abcdef0123456789abcdef';
const HEX16 = '0123456789abcdef';

describe('activity-server context', () => {
  it('validates and normalizes request ids using the shared API rule', () => {
    const valid = '0b6f1c52-3f43-4a52-9a52-5d1f8d3b7c11';
    expect(isValidRequestId(valid)).toBe(true);
    expect(normalizeRequestId(valid)).toBe(valid);
    for (const bad of ['abc', 'a b c d e f g', 'a'.repeat(65), 'line\nbreak123', undefined, 42]) {
      expect(isValidRequestId(bad)).toBe(false);
      const normalized = normalizeRequestId(bad);
      expect(normalized).not.toBe(bad);
      expect(isValidRequestId(normalized)).toBe(true);
    }
  });

  it('validates traceparent, rejects zero/invalid values and creates child spans', () => {
    const parent = formatTraceparent(HEX32, HEX16);
    expect(parseTraceparent(parent)).toEqual({ traceId: HEX32, spanId: HEX16, flags: '01' });
    expect(isValidTraceparent(parent)).toBe(true);
    expect(parseTraceparent(`00-${'0'.repeat(32)}-${HEX16}-01`)).toBeNull();
    expect(parseTraceparent(`00-${HEX32}-${'0'.repeat(16)}-01`)).toBeNull();
    expect(parseTraceparent('01-invalid')).toBeNull();
    expect(parseTraceparent(undefined)).toBeNull();

    const child = createTrace(parent);
    expect(child.traceId).toBe(HEX32);
    expect(child.spanId).not.toBe(HEX16);
    expect(child.traceparent).toBe(formatTraceparent(HEX32, child.spanId));

    const root = createTrace('not-a-traceparent');
    expect(root.traceId).not.toBe(HEX32);
    expect(isValidTraceparent(root.traceparent)).toBe(true);
    expect(newTraceId()).toMatch(/^[0-9a-f]{32}$/);
    expect(newTraceId()).not.toBe('0'.repeat(32));
    expect(newSpanId()).toMatch(/^[0-9a-f]{16}$/);
    expect(newSpanId()).not.toBe('0'.repeat(16));
  });

  it('reuses one trace per incoming request and a fresh child span per call', () => {
    __resetTraceCacheForTests();
    const requestId = '0b6f1c52-3f43-4a52-9a52-5d1f8d3b7c11';
    const first = traceForRequest(requestId);
    const second = traceForRequest(requestId);
    expect(first.requestId).toBe(requestId);
    expect(first.traceId).toBe(second.traceId);
    expect(first.spanId).not.toBe(second.spanId);
    expect(first.traceparent).not.toBe(second.traceparent);

    const bad = traceForRequest('bad id\nsecret');
    expect(bad.requestId).not.toContain('secret');
    expect(isValidRequestId(bad.requestId)).toBe(true);
    expect(childTrace(first.traceId).traceId).toBe(first.traceId);
  });

  it('carries request context through AsyncLocalStorage', () => {
    const requestId = '0b6f1c52-3f43-4a52-9a52-5d1f8d3b7c11';
    const result = runWithRequestContext(
      { requestId, traceparent: `00-${HEX32}-${HEX16}-01` },
      () => {
        const ctx = getRequestContext();
        const child = childTraceContext();
        return {
          ctx,
          child,
          currentRequestId: currentRequestId(),
          currentTraceparent: currentTraceparent(),
        };
      },
    );
    expect(result.ctx?.requestId).toBe(requestId);
    expect(result.ctx?.traceId).toBe(HEX32);
    expect(result.currentRequestId).toBe(requestId);
    expect(result.currentTraceparent).toBe(result.ctx?.traceparent);
    expect(result.child?.traceId).toBe(HEX32);
    expect(result.child?.spanId).not.toBe(result.ctx?.spanId);
    expect(getRequestContext()).toBeUndefined();
  });

  it('formats and parses only the opaque req Server-Timing value', () => {
    const requestId = '0b6f1c52-3f43-4a52-9a52-5d1f8d3b7c11';
    expect(formatServerTiming(requestId)).toBe(`req;desc="${requestId}"`);
    expect(parseServerTiming(`cache;desc="x", req;desc="${requestId}"`)).toBe(requestId);
    expect(parseServerTiming(`req;desc="bad value"`)).toBeNull();
    expect(parseServerTiming('')).toBeNull();
    const injected = formatServerTiming('bad"injection');
    expect(injected).not.toContain('injection');
  });
});
