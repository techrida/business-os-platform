import type { IntegrationCallDto, IntegrationConnectionDto } from '@bos/contracts';

const DEFAULT_ID = '11111111-1111-4111-8111-111111111111';
const DEFAULT_ROW_ID = '33333333-3333-4333-8333-333333333333';
const DEFAULT_EVENT_ID = '44444444-4444-4444-8444-444444444444';

export const hook = (over: Record<string, unknown> = {}) => ({
  id: DEFAULT_ID,
  name: 'Books sync',
  url: 'https://books.example.com/hook',
  eventTypes: ['approval.decided'],
  status: 'active',
  consecutiveFailures: 0,
  disabledReason: null,
  lastDelivery: null,
  version: 3,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

export const delivery = (over: Record<string, unknown> = {}) => ({
  id: DEFAULT_ROW_ID,
  subscriptionId: DEFAULT_ID,
  eventId: DEFAULT_EVENT_ID,
  eventType: 'approval.decided',
  replaySeq: 0,
  status: 'dead',
  attempts: 5,
  nextAttemptAt: null,
  responseStatus: 500,
  lastError: 'Receiver answered 500',
  deliveredAt: null,
  createdAt: '2026-12-04T06:00:00.000Z',
  ...over,
});

export const conn = (over: Partial<IntegrationConnectionDto> = {}): IntegrationConnectionDto => ({
  id: DEFAULT_ID,
  adapterKey: 'echo',
  name: 'Echo test',
  config: {},
  hasCredentials: false,
  status: 'active',
  consecutiveFailures: 0,
  lastOkAt: '2026-12-04T06:00:00.000Z',
  lastError: null,
  version: 2,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-04T06:00:00.000Z',
  ...over,
});

export const callRow = (over: Partial<IntegrationCallDto> = {}): IntegrationCallDto => ({
  id: DEFAULT_ROW_ID,
  connectionId: DEFAULT_ID,
  direction: 'out',
  operation: 'echo',
  status: 'dead',
  attempts: 5,
  maxAttempts: 5,
  nextAttemptAt: null,
  requestSummary: null,
  responseSummary: null,
  externalRef: null,
  error: 'Provider answered 503',
  createdAt: '2026-12-04T06:00:00.000Z',
  finishedAt: '2026-12-04T06:40:00.000Z',
  ...over,
});
