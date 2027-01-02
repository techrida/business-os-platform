// Match the backend writes of each flow, not the incidental reads of the resulting page.
// Many API calls made by one Workspace request share the same Caddy correlation ID.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const actions = {
  'approve-step-1': { method: 'POST', path: /^\/v1\/approvals\/requests\/[^/]+\/actions$/ },
  'submit-memo': { method: 'POST', path: /^\/v1\/test-memos\/[^/]+\/submit$/ },
  'save-quotation': { method: 'POST', path: /^\/v1\/quotations$/ },
  'issue-invoice': { method: 'POST', path: /^\/v1\/invoices\/[^/]+\/issue$/ },
  'record-payment': { method: 'POST', path: /^\/v1\/payments$/ },
  'submit-purchase-request': {
    method: 'POST',
    path: /^\/v1\/procurement\/purchase-requests\/[^/]+\/submit$/,
  },
  'enter-vendor-bill': { method: 'POST', path: /^\/v1\/payables\/bills$/ },
  'confirm-receipt': { method: 'POST', path: /^\/v1\/procurement\/receipts\/[^/]+\/confirm$/ },
  'dispatch-delivery': {
    method: 'POST',
    path: /^\/v1\/inventory\/delivery-orders\/[^/]+\/dispatch$/,
  },
  'open-commercial-dashboard': {
    method: 'GET',
    path: /^\/v1\/reports\/(?:pipeline|quotations|approval_aging|quotations_expiring)$/,
  },
  'create-lead': { method: 'POST', path: /^\/v1\/leads$/ },
  'portal-invoices': { method: 'GET', path: /^\/v1\/portal\/invoices$/ },
  'portal-submit-quotation': {
    method: 'POST',
    path: /^\/v1\/portal\/vendor\/quotation-submissions$/,
  },
};

function stripQuery(url) {
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

function* jsonLines(text) {
  for (const line of text.split('\n')) {
    try {
      yield JSON.parse(line);
    } catch {
      // Non-JSON log lines or a torn final line are not records.
    }
  }
}

const duration = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function parseTimings(text) {
  return [...jsonLines(text)].filter(
    (row) =>
      typeof row?.name === 'string' &&
      duration(row.pageMs) &&
      typeof row.ok === 'boolean' &&
      Array.isArray(row.requestIds) &&
      row.requestIds.every((id) => typeof id === 'string'),
  );
}

/**
 * Index the API's own pino-http request completions (req.id, method, path without query, and
 * responseTime in milliseconds). Telemetry endpoints are excluded so activity uploads never
 * inflate business flow timings. Query strings are stripped so values never enter artifacts.
 */
export function parseApiLog(text) {
  const byId = new Map();
  for (const row of jsonLines(text)) {
    const req = row?.req;
    if (
      row?.msg !== 'request completed' ||
      !duration(row.responseTime) ||
      typeof req?.id !== 'string' ||
      typeof req?.method !== 'string' ||
      typeof req?.url !== 'string'
    )
      continue;
    const path = stripQuery(req.url);
    if (path.startsWith('/v1/telemetry/') || path.startsWith('/v1/diagnostics/')) continue;
    const requests = byId.get(req.id) ?? [];
    requests.push({ method: req.method.toUpperCase(), path, ms: row.responseTime });
    byId.set(req.id, requests);
  }
  return byId;
}

/** The sample's request IDs whose API completions include its flow's exact method + path match. */
function actionMatches(sample, byId) {
  if (!Object.hasOwn(actions, sample.name)) return [];
  const action = actions[sample.name];
  return [...new Set(sample.requestIds)]
    .map((id) => ({
      id,
      requests: (byId.get(id) ?? []).filter(
        (request) => request.method === action.method && action.path.test(request.path),
      ),
    }))
    .filter(({ requests }) => requests.length > 0);
}

/** Sorted IDs of the action calls a sample made. Each attempt's action call has its own Caddy ID. */
export function actionRequestIds(sample, byId) {
  return actionMatches(sample, byId)
    .map(({ id }) => id)
    .sort();
}

/** Sum responseTime for the matched action calls in a flow. No match is unknown, not 0 ms. */
export function matchBackend(sample, byId) {
  const matched = actionMatches(sample, byId).flatMap(({ requests }) => requests);
  return matched.length === 0 ? null : matched.reduce((total, request) => total + request.ms, 0);
}

export function readOptional(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const samples = parseTimings(readOptional(process.argv[2] ?? '.dev/qa-flow-timings.jsonl'));
  const log = parseApiLog(readOptional(process.argv[3] ?? '.dev/logs/api.log'));
  for (const sample of samples) {
    process.stdout.write(
      `${JSON.stringify({ ...sample, backendMs: matchBackend(sample, log) })}\n`,
    );
  }
}
