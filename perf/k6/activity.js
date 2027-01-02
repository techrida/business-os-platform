/* global __ENV */
import exec from 'k6/execution';
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { request, staffSession, portalSession } from './lib/staff.js';
import { sessionTokens } from './lib/session-tokens.mjs';
import { summaryTrendStats } from './lib/workload.js';

const WARMUP_SECONDS = 120;
const BLOCK_MINUTES = 20;
const SOAK_MINUTES = 30;
const EVENTS_PER_BATCH = 12;
const OBSERVED_BATCH_SIZES_BYTES = [1889, 2621];
const NORMAL_EVENTS_PER_SECOND = 1;
const SUSTAINED_EVENTS_PER_SECOND = 5;
const BURST_MULTIPLIER = 5;
const BURSTS = 5;
const MAX_INGEST_P95_MS = 150;
const MAX_INGEST_ERROR_RATE = 0.01;

function positiveNumberEnv(name, fallback) {
  const raw = __ENV[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, got "${raw}"`);
  }
  return value;
}

function allowedPhases() {
  return ['normal', 'burst', 'soak'];
}

function parseExpect() {
  const value = __ENV.K6_ACTIVITY_EXPECT || 'accepted';
  if (!['none', 'accepted', 'backpressure', 'failed'].includes(value)) {
    throw new Error(`K6_ACTIVITY_EXPECT must be none, accepted, backpressure or failed, got "${value}"`);
  }
  return value;
}

const staff = positiveNumberEnv('K6_STAFF', 25);
if (!Number.isInteger(staff) || ![25, 50].includes(staff)) {
  throw new Error('K6_STAFF must be 25 or 50 for the activity comparison');
}
const phase = __ENV.K6_ACTIVITY_PHASE || 'normal';
if (!allowedPhases().includes(phase)) {
  throw new Error(`K6_ACTIVITY_PHASE must be one of ${allowedPhases().join(', ')}, got "${phase}"`);
}
const expect = parseExpect();
const duration =
  __ENV.K6_ACTIVITY_DURATION ||
  (phase === 'soak' ? `${SOAK_MINUTES}m` : `${BLOCK_MINUTES}m`);
const warmup = __ENV.K6_ACTIVITY_WARMUP || `${WARMUP_SECONDS}s`;
const block = __ENV.K6_ACTIVITY_BLOCK || '1';
const baseEventsPerSecond = positiveNumberEnv('K6_ACTIVITY_EVENTS_PER_SECOND', NORMAL_EVENTS_PER_SECOND);
if (phase === 'burst' && baseEventsPerSecond > SUSTAINED_EVENTS_PER_SECOND * BURST_MULTIPLIER) {
  throw new Error('Burst event rate is outside the configured 5x burst envelope');
}
const eventsPerSecond = phase === 'burst' ? baseEventsPerSecond * BURST_MULTIPLIER : baseEventsPerSecond;
const batchRate = Math.max(1, Math.round((staff * eventsPerSecond) / EVENTS_PER_BATCH));

const thresholds = {
  checks: ['rate>0.99'],
  dropped_iterations: ['count==0'],
  'http_req_duration{flow:activity-staff-auth}': ['p(95)<300', 'p(99)<800'],
  'http_req_failed{flow:activity-staff-auth}': ['rate<0.01'],
  'http_req_failed{flow:activity-portal-invoices}': ['rate<0.01'],
  'http_req_failed{flow:activity-portal-rfqs}': ['rate<0.01'],
};
if (expect === 'accepted') {
  thresholds['http_req_failed{flow:activity-batch}'] = [`rate<${MAX_INGEST_ERROR_RATE}`];
  thresholds['http_req_duration{flow:activity-batch}'] = [`p(95)<${MAX_INGEST_P95_MS}`];
}
if (expect !== 'none') {
  thresholds['http_reqs{flow:activity-batch}'] = ['count>0'];
}

const activityScenarios =
  expect === 'none'
    ? {}
    : {
        activity_warmup: {
          executor: 'constant-arrival-rate',
          rate: batchRate,
          timeUnit: '1s',
          duration: warmup,
          preAllocatedVUs: Math.max(5, Math.ceil(batchRate * 2) + 1),
          maxVUs: Math.max(20, Math.ceil(batchRate * 6) + 1),
          exec: 'activityWork',
        },
        activity: {
          executor: 'constant-arrival-rate',
          rate: batchRate,
          timeUnit: '1s',
          startTime: warmup,
          duration,
          preAllocatedVUs: Math.max(5, Math.ceil(batchRate * 2) + 1),
          maxVUs: Math.max(20, Math.ceil(batchRate * 6) + 1),
          exec: 'activityWork',
        },
      };

export const options = {
  summaryTrendStats,
  scenarios: {
    staff_warmup: {
      executor: 'constant-vus',
      vus: staff,
      duration: warmup,
      exec: 'staffWork',
    },
    portal_warmup: {
      executor: 'constant-vus',
      vus: 2,
      duration: warmup,
      exec: 'portalWork',
    },
    staff: {
      executor: 'constant-vus',
      vus: staff,
      startTime: warmup,
      duration,
      exec: 'staffWork',
    },
    portal: {
      executor: 'constant-vus',
      vus: 2,
      startTime: warmup,
      duration,
      exec: 'portalWork',
    },
    ...activityScenarios,
  },
  thresholds,
};

const staffRoles = ['founder', 'sales', 'accountant', 'finance', 'management', 'procurement', 'warehouse'];
const roleKeys = {
  founder: 'founder',
  sales: 'sales',
  accountant: 'accountant',
  finance: 'finance',
  management: 'management',
  procurement: 'procurement',
  warehouse: 'warehouse',
  customer_user: 'customer_user',
  vendor_user: 'vendor_user',
};
const renew = (role) => (role.endsWith('_user') ? portalSession(role) : staffSession(role));

function randomUuidV4() {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 36; i += 1) {
    if (i === 8 || i === 13 || i === 18 || i === 23) out += '-';
    else if (i === 14) out += '4';
    else if (i === 19) out += hex[(Math.floor(Math.random() * 4) + 8) | 0];
    else out += hex[Math.floor(Math.random() * 16)];
  }
  return out;
}

function originOf(url) {
  const matched = /^(https?:\/\/[^/]+)/.exec(url);
  if (!matched) throw new Error('Activity endpoint must be an absolute http(s) URL');
  return matched[1];
}

function requireEnv(name) {
  const value = __ENV[name];
  if (!value) fail(`${name} is required for activity load`);
  return value;
}

function claimLease(endpointName, cookieName, surface) {
  const endpoint = __ENV[endpointName] || (surface === 'workspace' ? 'https://app.localhost/telemetry/activity' : 'https://portal.localhost/telemetry/activity');
  const cookie = requireEnv(cookieName);
  const origin = originOf(endpoint);
  const leaseUrl = origin + '/telemetry/activity/lease';
  const res = http.post(leaseUrl, '{}', {
    headers: {
      'content-type': 'application/json',
      origin,
      cookie,
    },
    redirects: 0,
    tags: { name: 'activity-lease', flow: 'activity-lease' },
  });
  check(res, { [`lease ${surface} answers 200`]: (r) => r.status === 200 }, { flow: 'activity-lease' });
  if (res.status !== 200) fail(`Activity lease for ${surface} answered ${res.status}`);
  const body = res.json();
  if (!body || typeof body.mode !== 'string') fail(`Activity lease for ${surface} returned no mode`);
  if (expect !== 'none' && body.mode === 'off') {
    fail(`Activity lease for ${surface} is off while K6_ACTIVITY_EXPECT=${expect}`);
  }
  if (expect !== 'none' && (typeof body.sessionAlias !== 'string' || !body.sessionAlias)) {
    fail(`Activity lease for ${surface} returned no sessionAlias`);
  }
  return { surface, endpoint, origin, cookie, ...body };
}

export function setup() {
  const sessions = Object.fromEntries(staffRoles.map((role) => [role, renew(role)]));
  sessions.customer_user = renew('customer_user');
  sessions.vendor_user = renew('vendor_user');
  if (Object.values(sessions).some((session) => session.expiresAt < Date.now() + 5 * 60000)) {
    fail('Token lifetime too short to renew');
  }
  if (expect === 'none') {
    return { sessions, activity: { targets: [] } };
  }
  const ws = claimLease('K6_ACTIVITY_WS_ENDPOINT', 'K6_ACTIVITY_WS_COOKIE', 'workspace');
  const pt = claimLease('K6_ACTIVITY_PT_ENDPOINT', 'K6_ACTIVITY_PT_COOKIE', 'portal');
  return { sessions, activity: { targets: [ws, pt] } };
}

function withTokens(setupData, now) {
  const sessions = { ...setupData.sessions };
  const margin = now + 6 * 60000;
  sessionTokens(sessions, renew, margin);
  const tokens = {};
  for (const [role, key] of Object.entries(roleKeys)) tokens[key] = sessions[role].token;
  return tokens;
}

export function staffWork(setupData) {
  const tokens = withTokens(setupData, Date.now());
  const role = staffRoles[exec.vu.idInTest % staffRoles.length];
  request(tokens[roleKeys[role]], 'activity-staff-auth', 'GET', '/v1/me', null, 200);
  request(tokens[roleKeys[role]], 'activity-staff-read', 'GET', '/v1/notifications?limit=5', null, 200);
  sleep(1 + Math.random() * 2);
}

export function portalWork(setupData) {
  const tokens = withTokens(setupData, Date.now());
  if (exec.vu.idInTest % 2 === 0) {
    request(tokens.customer_user, 'activity-portal-invoices', 'GET', '/v1/portal/invoices?limit=25&offset=0', null, 200);
  } else {
    request(tokens.vendor_user, 'activity-portal-rfqs', 'GET', '/v1/portal/vendor/rfqs', null, 200);
  }
  sleep(2 + Math.random() * 4);
}

function buildBatch(target, targetBytes) {
  const now = Date.now();
  const route = target.surface === 'workspace' ? 'ws.leads' : 'pt.invoices';
  const events = [];
  for (let i = 0; i < EVENTS_PER_BATCH; i += 1) {
    events.push({
      seq: i + 1,
      wallMs: now,
      monoMs: i * 50,
      route,
      kind: 'page',
      stage: 'commit',
      detail: {},
    });
  }
  const batch = {
    v: 1,
    policy: Number.isInteger(target.policy) && target.policy >= 1 ? target.policy : 1,
    build: typeof target.build === 'string' && target.build.length > 0 ? target.build : 'k6-activity',
    sessionAlias: target.sessionAlias,
    tab: randomUuidV4(),
    doc: randomUuidV4(),
    batch: randomUuidV4(),
    sentMs: now,
    lost: [],
    events,
  };
  const baseLen = JSON.stringify(batch).length;
  const extra = targetBytes - baseLen;
  if (extra < 0) fail(`Observed batch size ${targetBytes} is smaller than the minimal Contract v1 batch (${baseLen})`);
  const padKeys = ['code', 'route', 'profile', 'gitSha', 'webBuild', 'apiBuild', 'workerBuild'];
  const slots = [];
  let minCostSum = 0;
  let nextSlot = 0;
  for (;;) {
    const distributable = extra - minCostSum;
    if (distributable >= 0 && distributable <= slots.length * 63) break;
    if (nextSlot >= events.length * padKeys.length) fail(`Cannot grow Contract v1 batch to ${targetBytes} bytes`);
    const eventIndex = nextSlot % events.length;
    const keyIndex = Math.floor(nextSlot / events.length);
    nextSlot += 1;
    const key = padKeys[keyIndex];
    const event = events[eventIndex];
    if (Object.prototype.hasOwnProperty.call(event.detail, key)) continue;
    const before = JSON.stringify(event).length;
    event.detail[key] = 'p';
    const cost = JSON.stringify(event).length - before;
    if (cost > distributable) {
      delete event.detail[key];
      fail(`Cannot allocate padding within the Contract v1 detail budget for ${targetBytes} bytes`);
    }
    minCostSum += cost;
    slots.push({ event, key });
  }
  let remaining = extra - minCostSum;
  for (const slot of slots) {
    if (remaining <= 0) break;
    const current = slot.event.detail[slot.key];
    const room = 64 - current.length;
    const take = Math.min(remaining, room);
    if (take <= 0) continue;
    let value = current;
    while (value.length < current.length + take) {
      value += value.length + 1 >= current.length + take ? 'p' : '.p';
    }
    slot.event.detail[slot.key] = value.slice(0, current.length + take);
    remaining -= take;
  }
  if (remaining !== 0) fail(`Cannot distribute padding to reach ${targetBytes} bytes`);
  for (const event of events) {
    if (JSON.stringify(event).length > 768) fail('Replay event exceeded the Contract v1 768-byte limit');
  }
  const body = JSON.stringify(batch);
  if (body.length !== targetBytes) fail(`Replay batch ${body.length} bytes, expected ${targetBytes}`);
  return body;
}

function allowedActivityStatuses(status) {
  if (expect === 'accepted') return status === 200;
  if (expect === 'backpressure') return [200, 429, 503, 504].includes(status);
  if (expect === 'failed') return [0, 403, 409, 429, 502, 503, 504].includes(status);
  return false;
}

export function activityWork(setupData) {
  const targets = setupData.activity.targets;
  if (!targets || targets.length === 0) return;
  const target = targets[exec.vu.idInTest % targets.length];
  const sizeIndex = (exec.scenario.iterationInTest + exec.vu.idInTest) % OBSERVED_BATCH_SIZES_BYTES.length;
  const targetBytes = OBSERVED_BATCH_SIZES_BYTES[sizeIndex];
  const body = buildBatch(target, targetBytes);
  const res = http.post(target.endpoint, body, {
    headers: {
      'content-type': 'application/json',
      origin: target.origin,
      cookie: target.cookie,
    },
    redirects: 0,
    tags: { name: 'activity-batch', flow: 'activity-batch', surface: target.surface },
  });
  check(
    res,
    { 'activity batch status allowed': (r) => allowedActivityStatuses(r.status) },
    { flow: 'activity-batch', surface: target.surface },
  );
  if (expect === 'accepted' && res.status === 200) {
    let receipt = null;
    try {
      receipt = res.json();
    } catch {
      receipt = null;
    }
    check(
      receipt,
      { 'activity receipt names the batch': (r) => r && typeof r.batch === 'string' && r.accepted >= 0 },
      { flow: 'activity-batch' },
    );
  }
}
