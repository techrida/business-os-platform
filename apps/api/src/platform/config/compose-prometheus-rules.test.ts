import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// The overview series (follow-up perf#1) are Prometheus recording rules shipped in compose.yaml. The six expressions
// are checked by the lead against a running Prometheus; this pins that the rules file exists and is loaded.
const compose = readFileSync(
  fileURLToPath(new URL('../../../../../infra/compose/compose.yaml', import.meta.url)),
  'utf8',
);

const RECORDS = [
  'bos:http_requests:rate5m',
  'bos:http_errors:ratio5m',
  'bos:http_request_duration_seconds:p95_5m',
  'bos:worker_heartbeat_age_seconds',
  'bos:queue_jobs_waiting',
  'bos:outbox_rows_unsent',
];

describe('Prometheus recording rules', () => {
  it('Prometheus loads the overview recording rules', () => {
    expect(compose).toContain('rule_files:');
    expect(compose).toContain('prometheus_rules_yml:');
    expect(compose).toContain('target: /etc/prometheus/rules/bos.yml');
    for (const name of RECORDS)
      expect(compose.match(new RegExp(`record: ${name}\\r?$`, 'gm')), name).toHaveLength(1);
  });
});
