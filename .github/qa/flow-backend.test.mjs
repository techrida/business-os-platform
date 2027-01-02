import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseApiLog, matchBackend } from './flow-backend.mjs';

const completion = (id, url, responseTime, method = 'POST') =>
  JSON.stringify({ msg: 'request completed', req: { id, url, method }, responseTime });

test('joins request completions by correlation ID, summing relevant writes rather than page reads', () => {
  const log = parseApiLog(
    [
      completion('id-1', '/v1/approvals/requests/a/actions', 12),
      completion('id-1', '/v1/approvals/inbox', 90, 'GET'),
      completion('id-1', '/v1/approvals/requests/a/actions', 3),
      completion('id-2', '/v1/approvals/requests/b/actions', 99),
      '{broken',
      JSON.stringify({ msg: 'request started', req: { id: 'id-1' }, responseTime: 200 }),
    ].join('\n'),
  );
  assert.equal(matchBackend({ name: 'approve-step-1', requestIds: ['id-1', 'id-1'] }, log), 15);
  assert.equal(matchBackend({ name: 'approve-step-1', requestIds: ['absent'] }, log), null);
  assert.equal(matchBackend({ name: 'approve-step-1', requestIds: [] }, log), null);
});

test('all thirteen flows match their exact method and path action endpoints', () => {
  const cases = [
    ['approve-step-1', 'POST', '/v1/approvals/requests/a/actions'],
    ['submit-memo', 'POST', '/v1/test-memos/a/submit'],
    ['save-quotation', 'POST', '/v1/quotations'],
    ['issue-invoice', 'POST', '/v1/invoices/a/issue'],
    ['record-payment', 'POST', '/v1/payments'],
    ['submit-purchase-request', 'POST', '/v1/procurement/purchase-requests/a/submit'],
    ['enter-vendor-bill', 'POST', '/v1/payables/bills'],
    ['confirm-receipt', 'POST', '/v1/procurement/receipts/a/confirm'],
    ['dispatch-delivery', 'POST', '/v1/inventory/delivery-orders/a/dispatch'],
    ['open-commercial-dashboard', 'GET', '/v1/reports/pipeline?from=2026-01-01'],
    ['create-lead', 'POST', '/v1/leads'],
    ['portal-invoices', 'GET', '/v1/portal/invoices?status=issued'],
    ['portal-submit-quotation', 'POST', '/v1/portal/vendor/quotation-submissions'],
  ];
  for (const [name, method, url] of cases) {
    assert.equal(
      matchBackend({ name, requestIds: ['id'] }, parseApiLog(completion('id', url, 17, method))),
      17,
      `${name} should match ${method} ${url}`,
    );
    const wrongMethod = method === 'GET' ? 'POST' : 'GET';
    assert.equal(
      matchBackend(
        { name, requestIds: ['id'] },
        parseApiLog(completion('id', url, 17, wrongMethod)),
      ),
      null,
      `${name} must reject ${wrongMethod} ${url}`,
    );
  }
});

test('multi-call commercial dashboard sums all matched GET report calls and ignores unrelated polls and telemetry', () => {
  const log = parseApiLog(
    [
      completion('edge-1', '/v1/reports/pipeline?owner=secret', 10, 'GET'),
      completion('edge-1', '/v1/reports/quotations?from=2026-01-01', 12, 'GET'),
      completion('edge-1', '/v1/reports/approval_aging', 8, 'GET'),
      completion('edge-1', '/v1/reports/quotations_expiring?window=30d', 15, 'GET'),
      completion('edge-1', '/v1/notifications/unread-count', 50, 'GET'),
      completion('edge-1', '/v1/telemetry/activity', 200, 'POST'),
      completion('edge-2', '/v1/reports/pipeline', 99, 'GET'),
    ].join('\n'),
  );
  assert.equal(
    matchBackend({ name: 'open-commercial-dashboard', requestIds: ['edge-1'] }, log),
    45,
  );
  assert.equal(log.get('edge-1').some((r) => r.path.includes('secret')), false);
  assert.equal(log.get('edge-1').some((r) => r.path.startsWith('/v1/telemetry/')), false);
});
